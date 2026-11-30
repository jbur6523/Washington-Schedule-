-- Extend frequency validation without replacing unrelated lifecycle or rounding logic.
begin;
do $$
declare signature text; definition text;
begin
 foreach signature in array array[
  'public.record_icu_rounding_action(uuid,text,jsonb,timestamptz)',
  'private.manage_icu_device(uuid,text,jsonb,jsonb,uuid,timestamptz)'
 ] loop
  definition:=pg_get_functiondef(signature::regprocedure);
  if position($list$'Q4WA','Q4','Q6','TID','BID'$list$ in definition)=0 then
   raise exception 'Expected treatment frequency validation missing in %',signature;
  end if;
  execute replace(definition,$list$'Q4WA','Q4','Q6','TID','BID'$list$,$list$'Q4WA','Q4','Q6','TID','BID','PRN'$list$);
 end loop;
end;
$$;
notify pgrst,'reload schema';
commit;
