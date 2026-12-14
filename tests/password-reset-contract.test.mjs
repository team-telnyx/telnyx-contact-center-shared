import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const root = new URL("../", import.meta.url);

test("password reset API and server action share the token-generating implementation", async () => {
  const [apiRoute, serverAction, implementation] = await Promise.all([
    readFile(new URL("app/api/auth/forgot-password/route.js", root), "utf8"),
    readFile(new URL("app/actions/auth.js", root), "utf8"),
    readFile(new URL("lib/password-reset.js", root), "utf8"),
  ]);

  assert.match(apiRoute, /requestPasswordReset/);
  assert.match(serverAction, /requestPasswordReset/);
  assert.match(implementation, /randomBytes\(32\)/);
  assert.match(implementation, /reset_password_token/);
  assert.match(implementation, /sendPasswordResetEmail/);
  assert.match(implementation, /if \(!user\)[\s\S]*return \{ ok: true \}/);
});

test("account email failures log operation and status without provider content", async () => {
  const source = await readFile(new URL("lib/email-notifications.js", root), "utf8");
  assert.match(source, /"email_delivery_failed"/);
  assert.match(source, /operation: "telnyx_email_send"/);
  assert.match(source, /status: error.status/);
  assert.doesNotMatch(source, /error\.message|error\.stack/);
});

test("password reset pages use the available configurable auth artwork", async () => {
  const pages = await Promise.all([
    readFile(new URL("components/auth-page-layout.jsx", root), "utf8"),
    readFile(new URL("app/reset-password/[token]/page.jsx", root), "utf8"),
    readFile(new URL("app/activate/[token]/page.jsx", root), "utf8"),
  ]);

  assert.match(await readFile(new URL("app/forgot-password/page.jsx",root),"utf8"), /Onboarding/);
  assert.match(await readFile(new URL("components/auth/Onboarding.jsx",root),"utf8"), /AuthPageLayout/);
  for (const page of pages) {
    assert.match(page, /AuthBrandLogo/);
    assert.match(page, /AuthRightImage/);
    assert.doesNotMatch(
      page,
      /telnyx_green_transparent\.png|cc_space\.jpg|telnyx_main\.png/,
    );
  }
});
