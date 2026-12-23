-- =============================================================
-- justapp.fi – maksun tila varaukselle (maksu vaihe 1)
-- EHDOTUS: EI AJETTU. Aja Supabase SQL Editorissa ENNEN kuin uusi koodi
-- (create-payment-intent, cancel-booking, stripe-webhook) otetaan käyttöön.
--
-- Miksi:
--  * Jo maksettua varausta ei voinut erottaa maksamattomasta -> kaksoismaksu mahdollinen.
--  * Stripe-maksun lopputulos (onnistui/epäonnistui/hyvitetty) ei tallentunut mihinkään.
--  * Maksutilaa ei saa voida muuttaa selaimesta: suojataan triggerillä.
-- =============================================================

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'unpaid',
  ADD COLUMN IF NOT EXISTS payment_intent_id text,
  ADD COLUMN IF NOT EXISTS amount_paid_cents integer,
  ADD COLUMN IF NOT EXISTS paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS refund_id text,
  ADD COLUMN IF NOT EXISTS refunded_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

DO $$ BEGIN
  ALTER TABLE public.bookings
    ADD CONSTRAINT bookings_payment_status_chk
    CHECK (payment_status IN ('unpaid','processing','paid','failed','refunded','refund_failed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Yksi PaymentIntent kuuluu enintään yhdelle varaukselle.
CREATE UNIQUE INDEX IF NOT EXISTS bookings_payment_intent_id_uidx
  ON public.bookings (payment_intent_id) WHERE payment_intent_id IS NOT NULL;

-- Selain (anon/authenticated) ei saa asettaa maksutietoja eikä hintaa.
-- Palvelinfunktiot käyttävät secret/service_role-avainta ja ohittavat tämän.
CREATE OR REPLACE FUNCTION public.bookings_protect_payment_columns()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.payment_status := 'unpaid';
      NEW.payment_intent_id := NULL; NEW.amount_paid_cents := NULL;
      NEW.paid_at := NULL; NEW.refund_id := NULL; NEW.refunded_at := NULL;
      NEW.cancelled_at := NULL; NEW.agreed_price_cents := NULL;
    ELSIF (NEW.payment_status, NEW.payment_intent_id, NEW.amount_paid_cents, NEW.paid_at,
           NEW.refund_id, NEW.refunded_at, NEW.cancelled_at, NEW.agreed_price_cents)
          IS DISTINCT FROM
          (OLD.payment_status, OLD.payment_intent_id, OLD.amount_paid_cents, OLD.paid_at,
           OLD.refund_id, OLD.refunded_at, OLD.cancelled_at, OLD.agreed_price_cents) THEN
      RAISE EXCEPTION 'payment columns can only be changed by the server';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS bookings_protect_payment_columns ON public.bookings;
CREATE TRIGGER bookings_protect_payment_columns
  BEFORE INSERT OR UPDATE ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.bookings_protect_payment_columns();

-- HUOM: tämä ei rajaa bookings.status-sarakkeen muutoksia selaimesta. Tarkista erikseen
-- bookings-taulun RLS-politiikat (kuka saa UPDATE/INSERT) – niitä ei ole tässä repossa.
-- Jumiutunut 'processing' ilman payment_intent_id:tä (funktio kaatui kesken) nollataan käsin:
--   UPDATE public.bookings SET payment_status='unpaid' WHERE id='<id>' AND payment_status='processing' AND payment_intent_id IS NULL;
