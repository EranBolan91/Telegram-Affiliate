/**
 * One-time login for the listening Telegram account.
 * Prints a session string - put it in .env as TG_SESSION.
 *   npm run login
 */
import 'dotenv/config';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const input = require('input');

async function main() {
  const apiId = Number(process.env.TG_API_ID);
  const apiHash = process.env.TG_API_HASH ?? '';
  if (!apiId || !apiHash) throw new Error('Set TG_API_ID and TG_API_HASH in .env first');

  const client = new TelegramClient(new StringSession(''), apiId, apiHash, { connectionRetries: 5 });
  await client.start({
    phoneNumber: async () => input.text('Phone number (with country code, e.g. +9725...): '),
    password: async () => input.password('2FA password (if set): '),
    phoneCode: async () => input.text('Code you received in Telegram: '),
    onError: (err) => console.error(err),
  });
  console.log('\nTG_SESSION=' + (client.session.save() as unknown as string));
  console.log('\nCopy the line above into .env. Keep it secret - it is a full login to that account.');
  await client.disconnect();
  process.exit(0);
}

void main();
