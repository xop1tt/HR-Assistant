-- Политики Row Level Security для PostgreSQL.
-- Приложение в начале каждой сессии выполняет
--   select set_config('app.organization_id', '<org>', false);
-- и видит только строки своей организации. Применять после создания таблиц
-- от имени владельца схемы; приложение должно подключаться другой ролью
-- (владелец таблиц обходит RLS, если не включён FORCE).

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['vacancies', 'requirements', 'candidates', 'analyses'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS org_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY org_isolation ON %I USING (organization_id = current_setting(''app.organization_id'', true))'
      ' WITH CHECK (organization_id = current_setting(''app.organization_id'', true))', t);
  END LOOP;
END $$;
