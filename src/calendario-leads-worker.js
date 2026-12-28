// Cloudflare Worker com Static Assets: API de leads + fallback para public/
const MAX_BODY_BYTES = 8192;
const NICHOS = new Set(["moda","beleza","restauracao","flores","papelaria","casa","saude","servicos","outro"]);

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function cleanText(value, maxLength) {
  return String(value ?? "").trim().replace(/\s+/g, " ").slice(0, maxLength);
}

function normalizeEmail(value) {
  return cleanText(value, 254).toLowerCase();
}

function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 254;
}

function normalizePhone(value) {
  let phone = String(value ?? "").replace(/[\s().-]/g, "");
  if (phone.startsWith("00")) phone = "+" + phone.slice(2);
  if (/^\d{9}$/.test(phone)) phone = "+351" + phone;
  if (/^351\d{9}$/.test(phone)) phone = "+" + phone;
  return phone;
}

function validPhone(phone) {
  return /^\+[1-9]\d{8,14}$/.test(phone);
}

function cleanSource(value) {
  const source = cleanText(value, 80).toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-");
  return source || "calendario-2027";
}

function validationError(message, field) {
  return jsonResponse({ok:false,error:"validation_error",field,message}, 400);
}

async function handleLeadPost(request, env) {
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return jsonResponse({ok:false,error:"unsupported_media_type",message:"Pedido inválido."}, 415);
  }

  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).host !== new URL(request.url).host) {
        return jsonResponse({ok:false,error:"origin_not_allowed",message:"Pedido inválido."}, 403);
      }
    } catch {
      return jsonResponse({ok:false,error:"origin_not_allowed",message:"Pedido inválido."}, 403);
    }
  }

  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_BODY_BYTES) {
    return jsonResponse({ok:false,error:"payload_too_large",message:"Pedido demasiado grande."}, 413);
  }

  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return jsonResponse({ok:false,error:"payload_too_large",message:"Pedido demasiado grande."}, 413);
  }

  let input;
  try {
    input = JSON.parse(rawBody);
  } catch {
    return validationError("Pedido inválido.", "body");
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return validationError("Pedido inválido.", "body");
  }

  if (cleanText(input.website, 200)) {
    return validationError("Pedido inválido.", "website");
  }

  const stage = cleanText(input.stage, 20);
  if (stage !== "calendar" && stage !== "pdf") {
    return validationError("Etapa inválida.", "stage");
  }

  const leadIdInput = cleanText(input.leadId, 80);
  const pdfByLead = stage === "pdf" && /^[0-9a-f-]{36}$/i.test(leadIdInput);
  const nome = cleanText(input.nome, 80);
  const email = normalizeEmail(input.email);
  const nicho = cleanText(input.nicho, 40).toLowerCase();
  const nichoOutro = nicho === "outro" ? cleanText(input.nichoOutro, 80) : "";
  const cidade = cleanText(input.cidade, 80);
  const whatsapp = input.whatsapp ? normalizePhone(input.whatsapp) : "";
  const consentReminders = input.consentReminders === true;
  const consentTextVersion = cleanText(input.consentTextVersion, 60) || "calendario-2027-v1";
  const source = cleanSource(input.source);
  const userAgent = cleanText(request.headers.get("user-agent"), 300);

  if (!pdfByLead) {
    if (nome.length < 2) return validationError("Escreva o seu primeiro nome.", "nome");
    if (!validEmail(email)) return validationError("Escreva um email válido.", "email");
    if (!NICHOS.has(nicho)) return validationError("Escolha o tipo de negócio.", "nicho");
    if (nicho === "outro" && nichoOutro.length < 2) return validationError("Escreva qual é o ramo.", "nichoOutro");
    if (cidade.length < 2) return validationError("Escreva a cidade ou o concelho.", "cidade");
  }
  if (stage === "pdf" && !validPhone(whatsapp)) return validationError("Escreva um número de WhatsApp válido.", "whatsapp");
  if (whatsapp && !validPhone(whatsapp)) return validationError("Escreva um número de WhatsApp válido.", "whatsapp");

  if (!env || !env.LEADS_DB || typeof env.LEADS_DB.prepare !== "function") {
    return jsonResponse({
      ok:false,
      error:"lead_storage_unavailable",
      message:"O registo está temporariamente indisponível. Fale com a TNT no WhatsApp."
    }, 503);
  }

  const now = new Date().toISOString();
  const newId = crypto.randomUUID();
  const pdfRequestedAt = stage === "pdf" ? now : null;
  const status = stage === "pdf" ? "pdf_requested" : "calendar_unlocked";

  try {
    if (pdfByLead) {
      const lead = await env.LEADS_DB
        .prepare("SELECT id, nome, nicho, nicho_outro, cidade FROM leads WHERE id = ? LIMIT 1")
        .bind(leadIdInput)
        .first();
      if (!lead) return validationError("Não encontrámos o seu registo. Desbloqueie novamente o calendário.", "leadId");
      await env.LEADS_DB.prepare(`
        UPDATE leads
        SET whatsapp = ?, consent_reminders = ?, consent_text_version = ?,
            source = ?, user_agent = ?, updated_at = ?, pdf_requested_at = ?, status = ?
        WHERE id = ?
      `).bind(
        whatsapp,
        consentReminders ? 1 : 0,
        consentTextVersion,
        source,
        userAgent || null,
        now,
        now,
        status,
        lead.id
      ).run();
      return jsonResponse({
        ok:true,
        leadId: lead.id,
        nome: lead.nome,
        nicho: lead.nicho,
        nichoOutro: lead.nicho_outro || "",
        cidade: lead.cidade,
        emailSent:false,
        pdfRequested:true,
        consentReminders
      });
    }

    const existing = await env.LEADS_DB
      .prepare("SELECT id, whatsapp, consent_reminders, pdf_requested_at, status FROM leads WHERE email = ? LIMIT 1")
      .bind(email)
      .first();

    const leadId = existing?.id || newId;
    const finalWhatsapp = whatsapp || existing?.whatsapp || null;
    const finalConsent = stage === "pdf"
      ? (consentReminders ? 1 : 0)
      : (existing ? Number(existing.consent_reminders || 0) : (consentReminders ? 1 : 0));
    const finalPdfRequestedAt = pdfRequestedAt || existing?.pdf_requested_at || null;
    const finalStatus = stage === "pdf" ? status : (existing?.status === "pdf_requested" ? "pdf_requested" : status);

    await env.LEADS_DB.prepare(`
      INSERT INTO leads (
        id, nome, email, whatsapp, nicho, nicho_outro, cidade,
        consent_reminders, consent_text_version, source, user_agent,
        created_at, updated_at, pdf_requested_at, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET
        nome = excluded.nome,
        whatsapp = excluded.whatsapp,
        nicho = excluded.nicho,
        nicho_outro = excluded.nicho_outro,
        cidade = excluded.cidade,
        consent_reminders = excluded.consent_reminders,
        consent_text_version = excluded.consent_text_version,
        source = excluded.source,
        user_agent = excluded.user_agent,
        updated_at = excluded.updated_at,
        pdf_requested_at = excluded.pdf_requested_at,
        status = excluded.status
    `).bind(
      leadId,
      nome,
      email,
      finalWhatsapp,
      nicho,
      nichoOutro || null,
      cidade,
      finalConsent,
      consentTextVersion,
      source,
      userAgent || null,
      now,
      now,
      finalPdfRequestedAt,
      finalStatus
    ).run();

    return jsonResponse({
      ok:true,
      leadId,
      emailSent:false,
      pdfRequested: Boolean(finalPdfRequestedAt),
      consentReminders: Boolean(finalConsent)
    }, existing ? 200 : 201);
  } catch (error) {
    console.error("calendario-leads storage error", error?.message || "unknown");
    return jsonResponse({
      ok:false,
      error:"storage_error",
      message:"Não foi possível guardar o pedido neste momento. Tente novamente ou fale com a TNT no WhatsApp."
    }, 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/calendario-leads") {
      if (request.method !== "POST") {
        return jsonResponse({ok:false,error:"method_not_allowed",message:"Método não permitido."}, 405);
      }
      return handleLeadPost(request, env);
    }

    if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== "function") {
      return new Response("Assets binding em falta.", {status: 500});
    }
    return env.ASSETS.fetch(request);
  }
};
