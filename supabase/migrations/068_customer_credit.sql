BEGIN;
-- Los créditos existentes conservan su identidad. Nunca unir por nombre.
CREATE TABLE public.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL REFERENCES public.locations(id),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 150),
  document text CHECK (document ~ '^[VEJPGC][0-9]{5,12}$'),
  phone text CHECK (phone ~ '^\+?[0-9]{7,15}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(location_id,document),
  UNIQUE(location_id,id)
);
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customers FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.customers TO authenticated;
CREATE POLICY customers_local ON public.customers TO authenticated
 USING(location_id=public.get_user_location(auth.uid()) AND public.get_user_role(auth.uid()) IN ('admin','venta'))
 WITH CHECK(location_id=public.get_user_location(auth.uid()) AND public.get_user_role(auth.uid()) IN ('admin','venta'));
ALTER TABLE public.debts ADD COLUMN customer_id uuid,
  ADD CONSTRAINT debts_customer_local FOREIGN KEY(location_id,customer_id)
  REFERENCES public.customers(location_id,id);
CREATE UNIQUE INDEX debts_one_open ON public.debts(location_id,customer_id)
  WHERE archived_at IS NULL AND customer_id IS NOT NULL;

CREATE FUNCTION public.cl_open_credit(p_id text,p_name text,p_amount numeric,p_note text,
 p_stamp timestamptz,p_document text,p_phone text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
 loc uuid:=public.get_user_location(auth.uid());
 cust public.customers;
 doc text:=nullif(upper(regexp_replace(p_document,'[ .-]','','g')),'');
 tel text:=nullif(regexp_replace(p_phone,'[ ()-]','','g'),'');
 label text:=trim(regexp_replace(p_name,'[[:space:]]+',' ','g'));
BEGIN
 IF p_amount IS NULL OR p_amount<=0 OR p_amount>=1e12 OR p_amount<>round(p_amount,2)
   OR p_stamp IS NULL OR label IS NULL OR label='' THEN RAISE EXCEPTION 'Datos del crédito inválidos'; END IF;
 IF doc IS NOT NULL THEN
   SELECT * INTO cust FROM public.customers WHERE location_id=loc AND document=doc;
 END IF;
 IF cust.id IS NULL THEN
   INSERT INTO public.customers(location_id,name,document,phone) VALUES(loc,label,doc,tel) RETURNING * INTO cust;
 ELSIF lower(cust.name)<>lower(label) OR (tel IS NOT NULL AND cust.phone IS DISTINCT FROM tel) THEN
   RAISE EXCEPTION 'El documento ya tiene otros datos. Revisa la ficha antes de continuar.';
 END IF;
 INSERT INTO public.debts(uuid,client_name,amount,description,timestamp,location_id,customer_id)
 VALUES(p_id,cust.name,p_amount,p_note,p_stamp,loc,cust.id);
 RETURN cust.id;
END $$;
REVOKE ALL ON FUNCTION public.cl_open_credit(text,text,numeric,text,timestamptz,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.cl_open_credit(text,text,numeric,text,timestamptz,text,text) TO authenticated;
COMMIT;
