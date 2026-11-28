-- Synthetic PostgreSQL policy model. It is not the Supabase Storage API.
CREATE ROLE drill_anon NOLOGIN;
CREATE ROLE drill_authenticated NOLOGIN;
CREATE ROLE drill_reader NOLOGIN NOINHERIT;
CREATE ROLE drill_inheriting NOLOGIN INHERIT;
CREATE ROLE drill_gateway NOLOGIN NOINHERIT;
GRANT drill_anon TO drill_reader;
GRANT drill_anon TO drill_inheriting;
GRANT drill_authenticated TO drill_inheriting;
GRANT drill_reader TO drill_gateway;
CREATE SCHEMA drill;
CREATE TABLE drill.objects (bucket text NOT NULL, name text NOT NULL);
INSERT INTO drill.objects VALUES ('synthetic', 'allowed'), ('synthetic', 'other'), ('outside', 'other'), ('public-fixture', 'public');
ALTER TABLE drill.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA drill TO drill_reader, drill_inheriting, drill_authenticated, drill_anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON drill.objects TO drill_reader, drill_inheriting, drill_authenticated, drill_anon;
CREATE POLICY intended ON drill.objects FOR SELECT TO drill_reader USING (bucket = 'synthetic' AND name = 'allowed');
CREATE POLICY broad_inherited ON drill.objects FOR SELECT TO drill_authenticated USING (bucket = 'outside');
CREATE POLICY anon_inherited ON drill.objects FOR SELECT TO drill_anon USING (bucket = 'synthetic' AND name = 'other');
CREATE POLICY public_policy ON drill.objects FOR SELECT TO PUBLIC USING (bucket = 'public-fixture');
SET ROLE drill_reader;
DO $$ BEGIN
  IF (SELECT count(*) FROM drill.objects WHERE bucket = 'synthetic' AND name = 'allowed') <> 1 THEN RAISE EXCEPTION 'expected allowed object'; END IF;
  IF (SELECT count(*) FROM drill.objects WHERE bucket = 'synthetic' AND name = 'other') <> 0 THEN RAISE EXCEPTION 'NOINHERIT leaked anon policy'; END IF;
  IF (SELECT count(*) FROM drill.objects WHERE bucket = 'outside') <> 0 THEN RAISE EXCEPTION 'outside object visible'; END IF;
  IF (SELECT count(*) FROM drill.objects WHERE bucket = 'public-fixture') <> 1 THEN RAISE EXCEPTION 'PUBLIC policy should still apply'; END IF;
  BEGIN
    INSERT INTO drill.objects VALUES ('synthetic', 'unauthorized');
    RAISE EXCEPTION 'insert unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  UPDATE drill.objects SET name = 'modified' WHERE bucket = 'synthetic' AND name = 'allowed';
  IF FOUND THEN RAISE EXCEPTION 'update unexpectedly succeeded'; END IF;
  DELETE FROM drill.objects WHERE bucket = 'synthetic' AND name = 'allowed';
  IF FOUND THEN RAISE EXCEPTION 'delete unexpectedly succeeded'; END IF;
END $$;
RESET ROLE;
SET ROLE drill_inheriting;
DO $$ BEGIN
  IF (SELECT count(*) FROM drill.objects WHERE bucket = 'outside') <> 1 THEN RAISE EXCEPTION 'expected inherited policy leakage'; END IF;
  IF (SELECT count(*) FROM drill.objects WHERE bucket = 'synthetic' AND name = 'other') <> 1 THEN RAISE EXCEPTION 'expected inherited anon leakage'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF NOT pg_has_role('drill_reader', 'drill_anon', 'MEMBER') THEN RAISE EXCEPTION 'NOINHERIT does not remove membership'; END IF;
  IF pg_has_role('drill_reader', 'drill_anon', 'USAGE') THEN RAISE EXCEPTION 'NOINHERIT should disable inherited usage'; END IF;
END $$;
SET SESSION AUTHORIZATION drill_gateway;
SET ROLE drill_reader;
SET ROLE drill_anon;
DO $$ BEGIN
  IF (SELECT count(*) FROM drill.objects WHERE bucket = 'synthetic' AND name = 'other') <> 1 THEN RAISE EXCEPTION 'expected role-switch privilege via membership'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
SELECT 'PASS: 12 synthetic RLS checks';

-- A dedicated collision-test role must be narrowed even when a permissive
-- policy applies to PUBLIC. This is a model, not hosted policy or a JWT test.
CREATE ROLE drill_collision NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA drill TO drill_collision;
GRANT SELECT, INSERT ON drill.objects TO drill_collision;
ALTER TABLE drill.objects ADD CONSTRAINT drill_objects_unique UNIQUE (bucket, name);
CREATE POLICY public_insert ON drill.objects FOR INSERT TO PUBLIC WITH CHECK (true);
CREATE POLICY collision_select ON drill.objects FOR SELECT TO drill_collision
  USING (bucket = 'synthetic' AND name IN ('allowed', 'control'));
CREATE POLICY collision_insert ON drill.objects FOR INSERT TO drill_collision
  WITH CHECK (bucket = 'synthetic' AND name IN ('allowed', 'control'));
CREATE POLICY collision_fence ON drill.objects AS RESTRICTIVE FOR ALL TO drill_collision
  USING (bucket = 'synthetic' AND name IN ('allowed', 'control'))
  WITH CHECK (bucket = 'synthetic' AND name IN ('allowed', 'control'));
SET SESSION AUTHORIZATION drill_collision;
DO $$ BEGIN
  IF (SELECT count(*) FROM drill.objects WHERE bucket = 'synthetic' AND name = 'allowed') <> 1 THEN RAISE EXCEPTION 'authorized occupied target missing'; END IF;
  IF (SELECT count(*) FROM drill.objects WHERE bucket = 'public-fixture') <> 0 THEN RAISE EXCEPTION 'PUBLIC select bypassed restrictive fence'; END IF;
  INSERT INTO drill.objects VALUES ('synthetic', 'control');
  IF (SELECT count(*) FROM drill.objects WHERE bucket = 'synthetic' AND name = 'control') <> 1 THEN RAISE EXCEPTION 'control insert not readable'; END IF;
  BEGIN
    INSERT INTO drill.objects VALUES ('synthetic', 'other-path');
    RAISE EXCEPTION 'PUBLIC insert bypassed restrictive fence';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO drill.objects VALUES ('synthetic', 'allowed');
    RAISE EXCEPTION 'occupied insert succeeded';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    EXECUTE 'SET ROLE drill_anon';
    RAISE EXCEPTION 'unexpected role membership';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET SESSION AUTHORIZATION;
SELECT 'PASS: 6 synthetic restrictive-fence checks';
