import React from 'react';
import { render } from '@testing-library/react';
import CookieConsent from '../components/CookieConsent';

// Roadmap 1.30: the Cookie Policy must be linked from the CookieConsent
// banner (not only from the footer). The banner renders whenever no
// consent cookie is set, which is the case in a fresh jsdom.
describe('CookieConsent banner', () => {
  it('links to the cookie policy and the privacy policy', () => {
    const { container } = render(<CookieConsent />);
    const links = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toContain('/cookies');
    expect(links).toContain('/privacy');
  });
});
