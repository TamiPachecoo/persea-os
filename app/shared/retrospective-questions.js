// Retrospectiva da jornada (Dez 2026) — the questions, shared by the
// student's page (client/retrospectiva.js) and the team's view
// (admin/client-onboarding.js → Questionários).
//
// Tone rule from Nay's team: honest answers, but always a positive outlook.
// So every question looks at progress, strengths and "what would make it even
// better" — never "what's missing", "what went wrong" or "are you
// disappointed". Scales measure growth from her own starting point, not
// against an ideal, so even a small step reads as a step forward.
export const RETRO_SECTIONS = [
  {
    key: 'inicio',
    title: 'De onde você partiu',
    intro: 'Vamos começar lembrando do ponto de partida. Quanto mais sincera você for, mais bonito fica ver o caminho.',
    questions: [
      { key: 'negocio_antes', type: 'textarea', label: 'Quando você começou na PERSEA, como você descreveria o seu negócio em poucas palavras?', placeholder: 'Ex.: atendia poucas clientes, sem saber bem como me apresentar…' },
      { key: 'desejo_inicial', type: 'textarea', label: 'Qual era o seu maior desejo ao entrar no programa?' },
    ],
  },
  {
    key: 'conquistas',
    title: 'O que já floresceu',
    intro: 'Toda evolução conta, das grandes às mais sutis.',
    questions: [
      { key: 'orgulho', type: 'textarea', label: 'Do que você mais se orgulha desde que começou?', placeholder: 'Pode ser um resultado, uma atitude nova, uma conversa que ficou mais leve…' },
      { key: 'mudancas', type: 'multi', label: 'Quais mudanças você já percebe? (marque quantas quiser)', options: ['Clareza sobre o meu posicionamento', 'Mais segurança para me apresentar', 'Imagem mais alinhada com quem eu sou', 'Comunicação mais clara', 'Mais clientes ou propostas', 'Preços mais justos para o meu trabalho', 'Mais organização na rotina', 'Mais confiança em mim mesma'] },
      { key: 'preparada', type: 'scale', label: 'De 0 a 10, o quanto você se sente mais preparada hoje do que quando começou?', low: 'Começando a sentir', high: 'Muito mais preparada' },
      { key: 'avanco_negocio', type: 'choice', label: 'Olhando para o seu negócio, em que momento você se vê agora?', options: ['Plantando as primeiras sementes', 'Já vejo os primeiros sinais de avanço', 'Avancei bastante', 'Sinto que estou em outro patamar'] },
    ],
  },
  {
    key: 'agora',
    title: 'Onde você está agora',
    intro: 'Um retrato de hoje, do jeito que ele é.',
    questions: [
      { key: 'negocio_hoje', type: 'textarea', label: 'Como você descreveria o seu negócio hoje, em poucas palavras?' },
      { key: 'palavra', type: 'text', label: 'Que palavra resume como você se sente nesta fase da jornada?', placeholder: 'Ex.: confiante, animada, em construção…' },
      { key: 'apoio', type: 'scale', label: 'De 0 a 10, o quanto você se sente acompanhada e apoiada no programa?', low: 'Pouco', high: 'Totalmente' },
    ],
  },
  {
    key: 'melhor',
    title: 'O que pode deixar tudo ainda melhor',
    intro: 'Sua opinião ajuda a Nay a ajustar a jornada para você.',
    questions: [
      { key: 'ainda_melhor', type: 'textarea', label: 'O que faria a sua experiência ficar ainda melhor daqui para frente?' },
      { key: 'mais_apoio', type: 'multi', label: 'Em quais temas você adoraria aprofundar? (opcional)', options: ['Posicionamento', 'Imagem e estilo', 'Conteúdo e redes sociais', 'Vendas', 'Precificação', 'Organização e rotina', 'Confiança e presença'] },
      { key: 'ritmo', type: 'choice', label: 'E o ritmo dos encontros, como está para você?', options: ['Está ótimo assim', 'Eu adoraria ir um pouco mais rápido', 'Eu adoraria um pouco mais de tempo entre eles'] },
    ],
  },
  {
    key: 'frente',
    title: 'Olhando para frente',
    intro: '',
    questions: [
      { key: 'proxima_conquista', type: 'textarea', label: 'Qual é a próxima conquista que você quer celebrar?' },
      { key: 'mensagem', type: 'textarea', label: 'Quer deixar uma mensagem para a Nay? (opcional)' },
    ],
  },
];
export const RETRO_QUESTIONS = RETRO_SECTIONS.flatMap((s) => s.questions);
// Answered enough to send: every question except the ones marked opcional.
export const isOptional = (q) => /opcional/i.test(q.label);
