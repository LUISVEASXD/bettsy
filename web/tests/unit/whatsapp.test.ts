import { describe, expect, it } from 'vitest';
import { buildWhatsAppMessage, buildWhatsAppUrl } from '../../src/shared/whatsapp';

const TEMPLATE =
  '¡Hola Bettsy! Soy {nombre} y confirmo mi asistencia a tu cumple este sábado 5 de diciembre a las 8:00 p. m. en Santa Birra.{acompanante}{quiz}';

describe('whatsapp link builder', () => {
  it('builds direct api.whatsapp.com URL without broken emoji glyphs', () => {
    const url = buildWhatsAppUrl('593900000000', TEMPLATE, {
      nombre: 'María José',
      acompanante: false,
    });
    expect(url.startsWith('https://api.whatsapp.com/send/?phone=593900000000&text=')).toBe(true);
    const decoded = decodeURIComponent(url.split('text=')[1]);
    expect(decoded).toContain('Soy María José');
    expect(decoded).not.toContain('acompañante');
    expect(decoded).not.toContain('quiz');
    expect(decoded).not.toContain('\uFFFD');
    expect(decoded).not.toContain('🎉');
  });

  it('includes companion and quiz score when present', () => {
    const msg = buildWhatsAppMessage(TEMPLATE, {
      nombre: 'Luis',
      acompanante: true,
      score: { correct: 5, total: 5 },
    });
    expect(msg).toContain('Soy Luis');
    expect(msg).toContain('Voy con acompañante.');
    expect(msg).toContain('En el quiz saqué 5/5.');
  });

  it('strips non-digit characters from +593 90 000 0000 and lone surrogates', () => {
    const url = buildWhatsAppUrl('+593 90 000 0000', '¡Hola \uFFFD {nombre}!', {
      nombre: 'Ana',
      acompanante: false,
    });
    expect(url.startsWith('https://api.whatsapp.com/send/?phone=593900000000&text=')).toBe(true);
    const decoded = decodeURIComponent(url.split('text=')[1]);
    expect(decoded).toBe('¡Hola Ana!');
  });
});
