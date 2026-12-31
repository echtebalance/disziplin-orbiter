-- Groq: von Qwen zurück auf gpt-oss-120b, das kann Deutsch besser (docs/KI_STATISTIK_SATELLIT_ENTWURF.md).
-- Zuerst die gemerkten Vorschläge dieser Leute löschen (danach fände die Bedingung niemanden mehr),
-- dann das Modell umstellen. reply_suggestions hängt am Instagram-Konto, ai_keys am Kunden.

DELETE FROM instagram.reply_suggestions s
USING instagram.accounts a, instagram.ai_keys k
WHERE s.account_id = a.id
  AND a.customer_id = k.customer_id
  AND k.provider = 'groq'
  AND k.model ILIKE '%qwen%';

UPDATE instagram.ai_keys SET model = 'openai/gpt-oss-120b'
WHERE provider = 'groq' AND model ILIKE '%qwen%';
