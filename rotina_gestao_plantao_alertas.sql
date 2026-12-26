-- Alertas do plantão noturno: controle de envio e agendamento.
-- Pré-requisito: segredo 'rotina_plantao_segredo' no Vault, igual ao secret ROTINA_PLANTAO_SEGREDO da função.
create table if not exists public.rotina_gestao_plantao_alertas (
  data date not null,
  chave text not null,
  enviado_em timestamptz not null default now(),
  primary key (data, chave)
);

alter table public.rotina_gestao_plantao_alertas enable row level security;
drop policy if exists rotina_gestao_admin_leitura on public.rotina_gestao_plantao_alertas;
create policy rotina_gestao_admin_leitura on public.rotina_gestao_plantao_alertas
  for select to authenticated using (public.is_admin());

select cron.schedule('rotina-gestao-plantao-alertas', '*/5 * * * *', $cron$
  select net.http_post(
    url := 'https://bzebborrqzvpdmvtieib.supabase.co/functions/v1/rotina-gestao-plantao-alertas',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-segredo', (select decrypted_secret from vault.decrypted_secrets where name = 'rotina_plantao_segredo')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
$cron$);
