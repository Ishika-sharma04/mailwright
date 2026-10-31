/**
 * seed-demo.ts — `npm run db:seed`: create a demo account with labelled demo
 * contacts so you can explore immediately.
 *   Email: demo@example.com   Password: demo-password
 * Safe to run more than once.
 */
import { bootstrap } from "../src/server/bootstrap";
import { one } from "../src/server/db/database";
import { registerUser } from "../src/server/modules/auth/auth.service";
import { loadDemoContacts } from "../src/server/modules/contacts/demo-data";

bootstrap();
const email = "demo@example.com";
let user = one<{ id: string }>("SELECT id FROM users WHERE email = ?", [email]);
if (!user) user = await registerUser({ name: "Demo User", email, password: "demo-password" });
const added = loadDemoContacts(user.id);
console.log(`Demo account ready: ${email} / demo-password (${added} demo contacts added).`);
