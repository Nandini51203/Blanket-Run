import readline from 'node:readline';
import { ROLES } from '../models/constants.js';
import { getItem, queryAllItems, stripKeys, transactWrite } from '../repositories/blanketRunRepo.js';
import { generateId, hashPassword, sanitizeText } from '../utils/crypto.js';
import { ConflictError, ValidationError } from '../utils/errors.js';
import { buildAuditPut } from '../services/auditService.js';
import { getConfig } from '../config/env.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Bootstraps the very first platform administrator securely.
 * Refuses to run if:
 *  - Any administrator user already exists, OR
 *  - The SYSTEM#BOOTSTRAP/ADMIN singleton lock already exists, OR
 *  - Email/password validation fails (password must be >= 12 chars).
 *
 * Never logs or returns passwords or secrets.
 */
export async function bootstrapFirstAdmin({ email, password, name = 'Platform Administrator' }) {
  // Validate runtime config (ensures production invariants hold before touching DB)
  getConfig();

  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!EMAIL_REGEX.test(normalizedEmail)) {
    throw new ValidationError('A valid administrator email address is required.');
  }

  const rawPassword = String(password || '');
  if (rawPassword.length < 12) {
    throw new ValidationError('Initial administrator password must be at least 12 characters long.');
  }

  const cleanName = sanitizeText(name || 'Platform Administrator');
  if (cleanName.length < 2) {
    throw new ValidationError('Administrator name must be at least 2 characters.');
  }

  // Check singleton lock and existing users
  const [bootstrapLock, existingUsers] = await Promise.all([
    getItem('SYSTEM#BOOTSTRAP', 'ADMIN'),
    queryAllItems({
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': 'ENTITY#USER' }
    })
  ]);

  const existingAdmin = existingUsers.find((u) => u.role === ROLES.ADMIN);
  if (bootstrapLock || existingAdmin) {
    throw new ConflictError(
      'An administrator already exists. Refusing to create a second initial administrator.'
    );
  }

  const now = new Date().toISOString();
  const userId = generateId('usr');
  const passwordHash = hashPassword(rawPassword);

  const adminUserItem = {
    PK: `USER#${userId}`,
    SK: 'PROFILE',
    GSI1PK: 'ENTITY#USER',
    GSI1SK: `${now}#${userId}`,
    entityType: 'User',
    userId,
    name: cleanName,
    email: normalizedEmail,
    passwordHash,
    role: ROLES.ADMIN,
    status: 'Active',
    phone: '',
    city: '',
    vehicleType: '',
    availabilityNote: 'Initial bootstrapped administrator',
    organizationId: null,
    createdAt: now,
    updatedAt: now
  };

  try {
    await transactWrite([
      {
        Put: {
          Item: {
            PK: 'SYSTEM#BOOTSTRAP',
            SK: 'ADMIN',
            entityType: 'SystemBootstrap',
            adminUserId: userId,
            bootstrappedAt: now
          },
          ConditionExpression: 'attribute_not_exists(PK)'
        }
      },
      {
        Put: {
          Item: {
            PK: `EMAIL#${normalizedEmail}`,
            SK: 'USER',
            userId,
            email: normalizedEmail,
            createdAt: now
          },
          ConditionExpression: 'attribute_not_exists(PK)'
        }
      },
      {
        Put: {
          Item: adminUserItem,
          ConditionExpression: 'attribute_not_exists(PK)'
        }
      },
      buildAuditPut({
        actorId: userId,
        actorName: cleanName,
        actorRole: ROLES.ADMIN,
        action: 'FIRST_ADMIN_BOOTSTRAPPED',
        targetType: 'User',
        targetId: userId,
        details: { email: normalizedEmail },
        timestamp: now
      })
    ]);
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw new ConflictError(
        'Administrator bootstrap conflict: either an admin or email already exists.'
      );
    }
    throw err;
  }

  return stripKeys(adminUserItem);
}

function promptQuestion(rl, query) {
  return new Promise((resolve) => rl.question(query, resolve));
}

function promptHiddenPassword(query) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    if (!stdin.isTTY) {
      const rl = readline.createInterface({ input: stdin, output: stdout });
      rl.question(query, (ans) => {
        rl.close();
        resolve(ans);
      });
      return;
    }

    stdout.write(query);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let password = '';
    const onData = (ch) => {
      if (ch === '\n' || ch === '\r' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        stdout.write('\n');
        resolve(password);
      } else if (ch === '\u0003') {
        stdin.setRawMode(false);
        process.exit(1);
      } else if (ch === '\u007f' || ch === '\b') {
        if (password.length > 0) {
          password = password.slice(0, -1);
          stdout.write('\b \b');
        }
      } else {
        password += ch;
        stdout.write('*');
      }
    };
    stdin.on('data', onData);
  });
}

async function runCli() {
  let email = process.env.INITIAL_ADMIN_EMAIL || '';
  let password = process.env.INITIAL_ADMIN_PASSWORD || '';
  let name = process.env.INITIAL_ADMIN_NAME || 'Platform Administrator';

  if (!email || !password) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    if (!email) {
      email = await promptQuestion(rl, 'Initial Administrator Email: ');
    }
    if (!process.env.INITIAL_ADMIN_NAME) {
      const enteredName = await promptQuestion(rl, 'Administrator Name (Platform Administrator): ');
      if (enteredName.trim()) name = enteredName.trim();
    }
    rl.close();
    if (!password) {
      password = await promptHiddenPassword('Initial Administrator Password (min 12 chars): ');
    }
  }

  const admin = await bootstrapFirstAdmin({ email, password, name });
  // Never log password or secret values
  console.log(JSON.stringify({
    success: true,
    message: 'Initial administrator created securely.',
    userId: admin.userId,
    email: admin.email,
    role: admin.role
  }, null, 2));
}

if (process.argv[1] && process.argv[1].endsWith('bootstrapAdmin.js')) {
  runCli().catch((err) => {
    console.error('Admin bootstrap failed:', err.message);
    process.exit(1);
  });
}
