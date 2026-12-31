import { describe, it, expect } from 'vitest';
import { portfolioHome, portfolioContact, type Lang } from '../src/i18n';

// pt segue o portfólio em /; en e es vão para /en/ (o site não tem espanhol).
describe('links para o portfólio', () => {
  const cases: [Lang, string, string][] = [
    ['pt', '/', '/#contact'],
    ['en', '/en/', '/en/#contact'],
    ['es', '/en/', '/en/#contact'],
  ];
  for (const [lang, home, contact] of cases) {
    it(`${lang}: voltar ${home} e contato ${contact}`, () => {
      expect(portfolioHome(lang)).toBe(home);
      expect(portfolioContact(lang)).toBe(contact);
    });
  }
});
