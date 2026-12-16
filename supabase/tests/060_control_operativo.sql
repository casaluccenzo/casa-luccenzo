-- Solo en desarrollo. Datos ficticios, sin persistencia.
begin;
do $$
declare t timestamptz:='2020-01-01 01:23:45+00'; cut timestamptz; previous timestamptz;
begin
 insert into public.debts(uuid,client_name,amount,timestamp) values ('qa-060','Prueba',5,t);
 perform public.cl_debt('qa-060',5,2.5,'qa-pay','qa',100);
 begin
 perform public.cl_debt('qa-060',5,2.5,'qa-pay-again','qa',100);
 raise exception 'Doble abono permitido' using errcode='22000';
 exception when raise_exception then if sqlerrm<>'Saldo desactualizado' then raise; end if; end;
 perform public.cl_debt('qa-060',2.5,2.5,'qa-pay2','qa',100);
 perform public.cl_debt('qa-060',0,null,null,'qa',null);
 if (select count(*) from public.debt_payments where debt_uuid='qa-060')<>2 then raise exception 'Historial perdido'; end if;
 insert into public.ingredients(id,name,unit,stock) values('qa-060','Prueba','kg',10);
 perform public.cl_add_ingredient('qa-060',5);
 if public.cl_add_ingredient('qa-060',3)<>18 then raise exception 'Stock'; end if;
 insert into public.sales(uuid,product_id,name,price,timestamp,bcv_rate) values('qa-old','qa','Prueba',1,t,100);
 begin
 perform public.cl_correct(t,array['qa-old'],'[{"uuid":"qa-old","product_id":"qa","name":"Prueba","price":2,"bcv_rate":100}]');
 raise exception 'Aceptó duplicado';
 exception when unique_violation then null; end;
 perform public.cl_correct(t,array['qa-old'],'[{"uuid":"qa-new","product_id":"qa","name":"Prueba","price":2,"bcv_rate":100}]');
 select last_close_time into previous from public.app_config where id=1;
 cut:=public.cl_close(previous,'qa');
 if not exists(select 1 from public.day_closes where closed_at=cut) then raise exception 'Falta corte'; end if;
 begin
 perform public.cl_close(previous,'qa');
 raise exception 'Doble cierre permitido' using errcode='22000';
 exception when raise_exception then if sqlerrm<>'Actualiza el corte antes de cerrar' then raise; end if; end;
end $$;
rollback;
