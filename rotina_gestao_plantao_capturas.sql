-- Capturas do monitoramento no fim do plantão: números, texto da tela e imagem.
-- Só a função (service role) grava; a leitura é restrita a administradores.
create table if not exists public.rotina_gestao_plantao_capturas (
  id bigint generated always as identity primary key,
  data date not null,
  capturado_em timestamptz not null default now(),
  metricas jsonb not null default '{}'::jsonb,
  texto text,
  imagem_path text
);
-- 'setor' (atendimentos filtrados), 'tv-suporte' ou 'tv-prime'
alter table public.rotina_gestao_plantao_capturas add column if not exists tela text not null default 'setor';
create index if not exists rotina_gestao_plantao_capturas_data on public.rotina_gestao_plantao_capturas (data);

alter table public.rotina_gestao_plantao_capturas enable row level security;
drop policy if exists rotina_gestao_admin_leitura on public.rotina_gestao_plantao_capturas;
create policy rotina_gestao_admin_leitura on public.rotina_gestao_plantao_capturas
  for select to authenticated using (public.is_admin());

insert into storage.buckets (id, name, public)
values ('rotina-gestao-plantao-prints', 'rotina-gestao-plantao-prints', false)
on conflict (id) do nothing;

drop policy if exists rotina_gestao_plantao_prints_leitura on storage.objects;
create policy rotina_gestao_plantao_prints_leitura on storage.objects
  for select to authenticated using (bucket_id = 'rotina-gestao-plantao-prints' and public.is_admin());
