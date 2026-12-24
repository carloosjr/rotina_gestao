-- Painel Gestão Operacional: acesso somente para administradores logados (public.is_admin()).
do $$
declare t text;
begin
  foreach t in array array['rotina_operacional_diaria','rotina_operacional_tarefas','rotina_operacional_senso_dono',
    'rotina_operacional_ausencias','rotina_operacional_workdesk','rotina_operacional_passagem_plantao','plantaonoturno_casos_smart']
  loop
    execute format('drop policy if exists rotina_gestao_admin on public.%I', t);
    execute format('create policy rotina_gestao_admin on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t);
  end loop;

  -- tabelas que o painel apenas lê
  foreach t in array array['plantaonoturno_turnos','plantaonoturno_atendimentos_grupo','plantaonoturno_filas',
    'plantaonoturno_ligacoes','plantaonoturno_agenda_indevida','plantaonoturno_demandas']
  loop
    execute format('drop policy if exists rotina_gestao_admin_leitura on public.%I', t);
    execute format('create policy rotina_gestao_admin_leitura on public.%I for select to authenticated using (public.is_admin())', t);
  end loop;
end $$;
