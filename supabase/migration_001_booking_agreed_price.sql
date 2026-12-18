-- =============================================================
-- justapp.fi – varauksen sovittu hinta (agreed_price_cents)
--
-- Miksi: maksun summa tuli aiemmin asiakkaan selaimesta
-- (kovakoodattu 5000 snt), eikä palvelin tarkistanut sitä.
-- Nyt tekijä asettaa hinnan hyväksyessään varauksen, hinta
-- tallennetaan tähän sarakkeeseen, ja create-payment-intent
-- veloittaa AINOASTAAN tämän arvon.
--
-- AJA TÄMÄ ENNEN kuin uusi koodi otetaan käyttöön: koodi lukee
-- sarakkeen, ja ilman sitä tekijäpaneeli ja varausten hyväksyntä
-- antavat virheen.
-- =============================================================

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS agreed_price_cents integer
  CHECK (agreed_price_cents IS NULL OR (agreed_price_cents >= 50 AND agreed_price_cents <= 5000000));
