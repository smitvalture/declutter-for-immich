/** Set by the gate once someone is signed in (and turned on). */
export const session = { signedIn: false };

/**
 * A 401 while signed in means the session ended (signed out elsewhere, turned off by the admin): reload into
 * sign-in. Never on the sign-in screen itself, where every request is a 401 and reloading would loop.
 */
export const watch401 = (fetchFn: typeof fetch, reload: () => void): typeof fetch => async (...args) => {
  const r = await fetchFn(...args);
  if (r.status === 401 && session.signedIn) reload();
  return r;
};
