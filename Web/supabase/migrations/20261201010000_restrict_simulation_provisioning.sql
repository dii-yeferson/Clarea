begin;
revoke execute on function public.provision_monitoring_simulation(uuid) from service_role;
revoke insert on table public.monitoring_simulation_people from service_role;
notify pgrst, 'reload schema';
commit;
