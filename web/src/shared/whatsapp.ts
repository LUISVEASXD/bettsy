export interface WhatsAppParams {
  nombre: string;
  acompanante: boolean;
  score?: { correct: number; total: number } | null;
}

function sanitizeMessage(text: string): string {
  // Strip lone UTF-16 surrogates and replacement characters so WhatsApp never displays broken glyphs
  return text.replace(/[\uD800-\uDFFF\uFFFD]/g, '').replace(/\s{2,}/g, ' ').trim();
}

export function buildWhatsAppMessage(template: string, params: WhatsAppParams): string {
  const cleanName = params.nombre.trim();
  const companionText = params.acompanante ? ' Voy con acompañante.' : '';
  const quizText =
    params.score !== undefined && params.score !== null
      ? ` En el quiz saqué ${params.score.correct}/${params.score.total}.`
      : '';

  return sanitizeMessage(
    template
      .replaceAll('{nombre}', cleanName)
      .replaceAll('{acompanante}', companionText)
      .replaceAll('{quiz}', quizText),
  );
}

export function buildRsvpEndpointUrl(
  baseUrl: string,
  template: string,
  params: WhatsAppParams,
): string {
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const text = buildWhatsAppMessage(template, params);
  return `${normalizedBase}rsvp?text=${encodeURIComponent(text)}`;
}

export function buildWhatsAppUrl(
  phoneNumber: string,
  template: string,
  params: WhatsAppParams,
): string {
  const digits = phoneNumber.replace(/\D/g, '');
  const text = buildWhatsAppMessage(template, params);
  return `https://api.whatsapp.com/send/?phone=${digits}&text=${encodeURIComponent(text)}`;
}
