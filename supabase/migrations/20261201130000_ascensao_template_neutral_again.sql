-- Volta a linguagem neutra ("a parte CONTRATANTE") no modelo do Ascensão,
-- que serve para homens e mulheres. O resto continua sendo o contrato da
-- Bruna. Mesmo tratamento para contratos do Ascensão ainda não enviados.
update public.contract_templates
   set body_template = private.neutral_contract_text(body_template), updated_at = now()
 where program = 'ascensao_marca';

update public.contracts
   set body_text = private.neutral_contract_text(body_text)
 where program = 'ascensao_marca'
   and autentique_document_id is null
   and status not in ('signed', 'completed', 'sent_for_signature')
   and body_text is not null;
