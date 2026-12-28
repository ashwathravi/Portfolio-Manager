import { expect, test } from '@playwright/test';

test.describe('Login', () => {
  test('renders the Google sign-in page without the app chrome', async ({ context, page }) => {
    await context.clearCookies();
    await page.goto('/login');

    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Continue with Google/ })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0);
  });

  test('links to the public privacy policy', async ({ context, page }) => {
    await context.clearCookies();
    await page.goto('/login');

    await page.getByRole('link', { name: 'Privacy Policy' }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible();
  });

  test('says continuing agrees to the terms, and links to them', async ({ context, page }) => {
    await context.clearCookies();
    await page.goto('/login');

    // Launch item i64.
    await expect(page.getByTestId('login-legal')).toHaveText(
      'By continuing, you agree to the Terms of Service and acknowledge the Privacy Policy. Atlas Wealth is not investment advice.',
    );
    await page.getByRole('link', { name: 'Terms of Service' }).click();
    await expect(page).toHaveURL(/\/terms$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Terms of Service' })).toBeVisible();
  });

  test('keeps the page a deep link asked for through the privacy policy detour', async ({ context, page }) => {
    await context.clearCookies();
    await page.goto('/login?callbackUrl=%2Fexecution');

    await page.getByRole('link', { name: 'Privacy Policy' }).click();
    await expect(page).toHaveURL(/\/privacy\?callbackUrl=%2Fexecution$/);
    await page.getByRole('link', { name: 'Back to sign in' }).click();
    await expect(page).toHaveURL(/\/login\?callbackUrl=%2Fexecution$/);
  });

  test('keeps it through the terms, and from one legal page to the other', async ({ context, page }) => {
    await context.clearCookies();
    await page.goto('/login?callbackUrl=%2Fexecution');

    await page.getByRole('link', { name: 'Terms of Service' }).click();
    await expect(page).toHaveURL(/\/terms\?callbackUrl=%2Fexecution$/);
    await page.locator('.pm-legal-footer').getByRole('link', { name: 'Privacy Policy' }).click();
    await expect(page).toHaveURL(/\/privacy\?callbackUrl=%2Fexecution$/);
    await page.getByRole('link', { name: 'Back to sign in' }).click();
    await expect(page).toHaveURL(/\/login\?callbackUrl=%2Fexecution$/);
  });
});

test.describe('Login — refused sign-ins', () => {
  test('a sign-in Google or the invite list refused says so', async ({ context, page }) => {
    await context.clearCookies();
    await page.goto('/login?error=AccessDenied');
    await expect(page.getByTestId('login-error')).toHaveText('Google sign-in was not approved for this workspace.');
  });

  test('a new account past open sign-up\'s daily limit is told to come back tomorrow (launch item i77)', async ({ context, page }) => {
    await context.clearCookies();
    await page.goto('/login?error=SignupLimit');
    await expect(page.getByTestId('login-error')).toHaveText('Atlas has opened all the new accounts it can for today. Try again tomorrow.');
    await expect(page.getByRole('button', { name: /Continue with Google/ })).toBeVisible();
  });

  test('the terms and privacy policy call the beta invite-only while sign-up is by invitation', async ({ context, page }) => {
    await context.clearCookies();
    await page.goto('/terms');
    await expect(page.getByText('a personal investment tracking app currently in an invite-only beta.', { exact: false })).toBeVisible();
    await expect(page.getByText('During the beta you need an invitation and a Google account to sign in.')).toBeVisible();
    await page.goto('/privacy');
    await expect(page.getByText('currently in an invite-only beta.', { exact: false })).toBeVisible();
  });
});

test.describe('Login — design review fixes', () => {
  test('uses the app brand mark and shows no raw backtick setup text', async ({ context, page }) => {
    await context.clearCookies();
    await page.goto('/login');
    await expect(page.locator('.pm-login-mark svg')).toBeVisible();
    await expect(page.getByText(/`AUTH_SECRET`/)).toHaveCount(0);
  });
});

test.describe('Login — a page from before a deploy', () => {
  test('reloads itself once, then says to reload', async ({ context, page }) => {
    await context.clearCookies();
    // The server refuses an action ID it doesn't have, as it does the ID of
    // an earlier build, so sign-in never starts and Google is never asked.
    let staleClicks = 0;
    await page.route('**/login', async (route) => {
      const headers = route.request().headers();
      if (!headers['next-action']) return route.continue();
      staleClicks += 1;
      await route.continue({ headers: { ...headers, 'next-action': `40${'0'.repeat(40)}` } });
    });
    await page.goto('/login');
    const signIn = page.getByRole('button', { name: /Continue with Google/ });
    test.skip(await signIn.isDisabled(), 'Sign-in is only set up with database sessions.');

    const reloaded = page.waitForEvent('load');
    await signIn.click();
    await reloaded;
    await expect(signIn).toBeVisible();
    await expect(page.getByText('Atlas was updated')).toHaveCount(0);

    // Still refused straight after the reload: no second one by itself.
    await signIn.click();
    await expect(page.getByRole('heading', { name: 'Atlas was updated' })).toBeVisible();
    expect(staleClicks).toBe(2);
    await page.getByRole('button', { name: 'Reload' }).click();
    await expect(signIn).toBeVisible();
  });
});
