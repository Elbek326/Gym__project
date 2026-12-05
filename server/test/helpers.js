/* test fixtures shared by the API tests */

/* the first account of an empty database: admin / admin123 (what the old core.ensureDefaultAdmin made). Use as run(null, ensureDefaultAdmin). */
export async function ensureDefaultAdmin(G) {
  if (G.values('users').length) return false;
  G._put('users', { id: 'u_admin', username: 'admin', password: await G.hashPassword('admin123'), role: 'admin', created_at: G.now().iso });
  return true;
}
