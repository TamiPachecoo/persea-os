-- Contrato padrão do Ascensão da Marca = o contrato da Luma revisado pela
-- Nay em 1/12/2026 (Dados da Contratação + 13 cláusulas). Os dados dela
-- viram campos automáticos; o contrato dela fica exatamente como está.
update public.contract_templates t
   set body_template = regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(l.body_text,
         E'\\nCONTRATANTE PF:[^\\n]*\\n', E'\n{{CONTRATANTE_LINE}}\n'),
         E'Valor total da contratação: [^\\n]*', 'Valor total da contratação: {{VALOR_TOTAL}}'),
         E'Forma de pagamento: .*?\\n\\nB\\. ENTREGAS', E'Forma de pagamento: {{CONDICOES_PAGAMENTO}}\n\nB. ENTREGAS'),
         E'\\nBelo Horizonte/MG, [0-9][^\\n]*\\.\\n', E'\nBelo Horizonte/MG, {{DATA_ASSINATURA}}.\n'),
         E'(FATOR N Gestão de Imagem +)' || l.full_name, E'\\1{{CONTRATANTE_NOME}}'),
       name = 'Mentoria Ascensão da Marca (6 meses) — modelo Luma',
       updated_at = now()
  from (select c.body_text, cl.full_name from public.contracts c join public.clients cl on cl.id = c.client_id
         where c.id = '1d174011-3f94-4f45-84e7-89e74397b18a') l
 where t.program = 'ascensao_marca';
