import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const testsDir = fileURLToPath(new URL('.', import.meta.url));
const fromWebRoot = (relativePath: string) => readFileSync(resolve(testsDir, '..', relativePath), 'utf8');

describe('base path links', () => {
  test('landing routes internal documents and artwork through the runtime base', () => {
    const source = fromWebRoot('src/components/LandingPage.tsx');

    expect(source).toContain("const heroImage = withRuntimeBase('/landing/hero-web.avif');");
    expect(source).toContain("const footerImage = withRuntimeBase('/landing/footer-cinema-web.avif');");
    expect(source).toContain("href={withRuntimeBase('/terms')}");
    expect(source).toContain("href={withRuntimeBase('/privacy')}");
    expect(source).not.toContain('url(/landing/hero-web.avif)');
    expect(source).not.toContain('url(/landing/footer-cinema-web.avif)');
  });

  test('static legal pages avoid root-absolute internal links and asset URLs', () => {
    const privacy = fromWebRoot('public/privacy.html');
    const terms = fromWebRoot('public/terms.html');
    const support = fromWebRoot('public/support.html');
    const deleteAccount = fromWebRoot('public/account/delete/index.html');
    const legalLocale = fromWebRoot('public/legal-locale.js');

    expect(privacy).not.toMatch(/(?:href|src)=["']\/(?!\/)/);
    expect(terms).not.toMatch(/(?:href|src)=["']\/(?!\/)/);
    expect(support).not.toMatch(/(?:href|src)=["']\/(?!\/)/);
    expect(deleteAccount).toContain('href="../../?returnTo=/account/delete"');
    expect(deleteAccount).toContain("fetch('../../api/account'");
    expect(deleteAccount).not.toMatch(/(?:href|src)=["']\/(?!\/)/);
    expect(legalLocale).toContain("fetch('legal-en.json')");
  });
});
