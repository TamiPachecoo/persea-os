-- Contrato padrão do Ascensão da Marca = o contrato assinado da Bruna
-- (6/11/2026). O texto dela é o modelo atual com "a CONTRATANTE" em vez
-- de "a parte CONTRATANTE" (anterior à troca de 12/11); fora isso, igual
-- palavra por palavra. Contratos do Ascensão ainda não enviados para
-- assinatura recebem a mesma redação; assinados/enviados ficam como estão.
update public.contract_templates
   set body_template = replace(replace(body_template, 'parte CONTRATANTE', 'CONTRATANTE'), 'Parte Contratante', 'Contratante'),
       name = 'Mentoria Ascensão da Marca (6 meses) — modelo Bruna',
       updated_at = now()
 where program = 'ascensao_marca';

update public.contracts
   set body_text = replace(replace(body_text, 'parte CONTRATANTE', 'CONTRATANTE'), 'Parte Contratante', 'Contratante')
 where program = 'ascensao_marca'
   and autentique_document_id is null
   and status not in ('signed', 'completed', 'sent_for_signature')
   and body_text is not null;
