export interface WhatsAppParams {
  nombre: string;
  acompanante: boolean;
  score?: { correct: number; total: number } | null;
}

export function buildWhatsAppMessage(template: string, params: WhatsAppParams): string {
  const cleanName = params.nombre.trim();
  const companionText = params.acompanante ? ' Voy con acompañante.' : '';
  const quizText =
    params.score !== undefined && params.score !== null
      ? ` En el quiz saqué ${params.score.correct}/${params.score.total}.`
      : '';

  return template
    .replaceAll('{nombre}', cleanName)
    .replaceAll('{acompanante}', companionText)
    .replaceAll('{quiz}', quizText);
}

export function buildWhatsAppUrl(
  phoneNumber: string,
  template: string,
  params: WhatsAppParams,
): string {
  const digits = phoneNumber.replace(/\D/g, '');
  const text = buildWhatsAppMessage(template, params);
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
