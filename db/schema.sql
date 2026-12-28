CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  whatsapp TEXT,
  nicho TEXT NOT NULL,
  nicho_outro TEXT,
  cidade TEXT NOT NULL,
  consent_reminders INTEGER NOT NULL DEFAULT 0 CHECK (consent_reminders IN (0, 1)),
  consent_text_version TEXT NOT NULL,
  source TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  pdf_requested_at TEXT,
  status TEXT NOT NULL DEFAULT 'calendar_unlocked'
);

CREATE INDEX IF NOT EXISTS idx_leads_nicho ON leads (nicho);
CREATE INDEX IF NOT EXISTS idx_leads_cidade ON leads (cidade);
CREATE INDEX IF NOT EXISTS idx_leads_consent_reminders ON leads (consent_reminders);
CREATE INDEX IF NOT EXISTS idx_leads_status ON leads (status);
CREATE INDEX IF NOT EXISTS idx_leads_created_at ON leads (created_at);
CREATE INDEX IF NOT EXISTS idx_leads_whatsapp ON leads (whatsapp);
