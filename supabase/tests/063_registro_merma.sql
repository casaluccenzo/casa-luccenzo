begin;
do $$
declare p text; n int; k text:=gen_random_uuid()::text;
begin
 select id, stock into strict p,n from public.products where stock>0 order by id limit 1;
 if public.cl_merma(k,p,1,'Daño','prueba')<>n-1 then raise exception 'Merma no registrada'; end if;
 if public.cl_merma(k,p,1,'Daño','prueba')<>n-1 then raise exception 'Duplicado'; end if;
 begin
 perform public.cl_merma(gen_random_uuid()::text,p,n,'Daño','prueba');
 raise exception 'Aceptó más que el stock' using errcode='22000';
 exception when raise_exception then if sqlerrm<>'Revisa el stock' then raise; end if; end;
end $$;
rollback;
