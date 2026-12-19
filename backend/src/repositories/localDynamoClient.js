import fs from 'node:fs';
import path from 'node:path';

/**
 * Local DynamoDB-compatible DocumentClient engine for local development and tests.
 *
 * Implements the AWS SDK v3 DynamoDBDocumentClient `.send(command)` contract
 * for GetCommand, PutCommand, UpdateCommand, DeleteCommand, QueryCommand,
 * BatchWriteCommand, and TransactWriteCommand with:
 * - Single-table PK/SK + GSI1/GSI2/GSI3 indexing
 * - Full ConditionExpression evaluation (attribute_exists, attribute_not_exists, comparisons, AND/OR/NOT, IN)
 * - Full UpdateExpression evaluation (SET arithmetic, if_not_exists, REMOVE, ADD)
 * - Atomic ACID TransactWriteCommand with TransactionCanceledException + CancellationReasons
 * - Atomic file persistence (temp file + rename)
 */

const GSI_MAP = {
  GSI1: { pk: 'GSI1PK', sk: 'GSI1SK' },
  GSI2: { pk: 'GSI2PK', sk: 'GSI2SK' },
  GSI3: { pk: 'GSI3PK', sk: 'GSI3SK' }
};

function deepClone(obj) {
  return obj === undefined ? undefined : structuredClone(obj);
}

function makeKey(pk, sk) {
  return `${String(pk)}\u0000${String(sk ?? '')}`;
}

function resolveName(token, names = {}) {
  return token.split('.').map((part) => (part.startsWith('#') ? (names[part] ?? part) : part));
}

function getAttr(item, pathParts) {
  if (!item) return undefined;
  let curr = item;
  for (const part of pathParts) {
    if (curr == null || typeof curr !== 'object') return undefined;
    curr = curr[part];
  }
  return curr;
}

function setAttr(item, pathParts, value) {
  let curr = item;
  for (let i = 0; i < pathParts.length - 1; i++) {
    const part = pathParts[i];
    if (curr[part] == null || typeof curr[part] !== 'object') {
      curr[part] = {};
    }
    curr = curr[part];
  }
  curr[pathParts[pathParts.length - 1]] = value;
}

function removeAttr(item, pathParts) {
  let curr = item;
  for (let i = 0; i < pathParts.length - 1; i++) {
    curr = curr?.[pathParts[i]];
    if (curr == null || typeof curr !== 'object') return;
  }
  delete curr[pathParts[pathParts.length - 1]];
}

function resolveValue(token, item, names, values) {
  const trimmed = token.trim();
  if (trimmed.startsWith(':')) {
    return values[trimmed];
  }
  return getAttr(item, resolveName(trimmed, names));
}

/**
 * Tokenize and evaluate a DynamoDB ConditionExpression / FilterExpression.
 */
function tokenizeExpr(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '(' || ch === ')' || ch === ',') {
      tokens.push(ch);
      i++;
      continue;
    }
    if (expr.slice(i, i + 2) === '<>' || expr.slice(i, i + 2) === '<=' || expr.slice(i, i + 2) === '>=') {
      tokens.push(expr.slice(i, i + 2));
      i += 2;
      continue;
    }
    if (ch === '=' || ch === '<' || ch === '>') {
      tokens.push(ch);
      i++;
      continue;
    }
    let j = i;
    while (j < expr.length && !/[\s(),=<>]/.test(expr[j])) {
      j++;
    }
    tokens.push(expr.slice(i, j));
    i = j;
  }
  return tokens;
}

function evaluateCondition(expr, item, names = {}, values = {}) {
  if (!expr || !expr.trim()) return true;
  const tokens = tokenizeExpr(expr);
  let pos = 0;

  function peek() {
    return tokens[pos];
  }
  function consume() {
    return tokens[pos++];
  }

  function parseOr() {
    let left = parseAnd();
    while (peek() && peek().toUpperCase() === 'OR') {
      consume();
      const right = parseAnd();
      left = left || right;
    }
    return left;
  }

  function parseAnd() {
    let left = parseNot();
    while (peek() && peek().toUpperCase() === 'AND') {
      consume();
      const right = parseNot();
      left = left && right;
    }
    return left;
  }

  function parseNot() {
    if (peek() && peek().toUpperCase() === 'NOT') {
      consume();
      return !parseNot();
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const tok = peek();
    if (tok === '(') {
      consume();
      const res = parseOr();
      if (peek() === ')') consume();
      return res;
    }

    if (tok === 'attribute_exists' || tok === 'attribute_not_exists' || tok === 'begins_with' || tok === 'contains') {
      const fn = consume();
      consume(); // '('
      const arg1 = consume();
      if (fn === 'attribute_exists' || fn === 'attribute_not_exists') {
        if (peek() === ')') consume();
        const val = getAttr(item, resolveName(arg1, names));
        return fn === 'attribute_exists' ? val !== undefined : val === undefined;
      }
      if (peek() === ',') consume();
      const arg2 = consume();
      if (peek() === ')') consume();
      const leftVal = resolveValue(arg1, item, names, values);
      const rightVal = resolveValue(arg2, item, names, values);
      if (fn === 'begins_with') {
        return typeof leftVal === 'string' && typeof rightVal === 'string' && leftVal.startsWith(rightVal);
      }
      if (fn === 'contains') {
        if (typeof leftVal === 'string') return leftVal.includes(String(rightVal));
        if (Array.isArray(leftVal)) return leftVal.includes(rightVal);
        return false;
      }
    }

    const leftTok = consume();
    const op = peek();
    if (!op) return Boolean(resolveValue(leftTok, item, names, values));

    if (op.toUpperCase() === 'IN') {
      consume(); // IN
      consume(); // '('
      const listVals = [];
      while (peek() && peek() !== ')') {
        const t = consume();
        if (t !== ',') {
          listVals.push(resolveValue(t, item, names, values));
        }
      }
      if (peek() === ')') consume();
      const leftVal = resolveValue(leftTok, item, names, values);
      return listVals.includes(leftVal);
    }

    if (op.toUpperCase() === 'BETWEEN') {
      consume();
      const lowTok = consume();
      consume(); // AND
      const highTok = consume();
      const v = resolveValue(leftTok, item, names, values);
      const lo = resolveValue(lowTok, item, names, values);
      const hi = resolveValue(highTok, item, names, values);
      return v !== undefined && v >= lo && v <= hi;
    }

    if (['=', '<>', '<', '<=', '>', '>='].includes(op)) {
      consume();
      const rightTok = consume();
      const lv = resolveValue(leftTok, item, names, values);
      const rv = resolveValue(rightTok, item, names, values);
      switch (op) {
        case '=': return lv === rv;
        case '<>': return lv !== rv;
        case '<': return lv !== undefined && rv !== undefined && lv < rv;
        case '<=': return lv !== undefined && rv !== undefined && lv <= rv;
        case '>': return lv !== undefined && rv !== undefined && lv > rv;
        case '>=': return lv !== undefined && rv !== undefined && lv >= rv;
        default: return false;
      }
    }

    return Boolean(resolveValue(leftTok, item, names, values));
  }

  return parseOr();
}

/**
 * Apply a DynamoDB UpdateExpression to an item clone.
 */
function applyUpdateExpression(item, updateExpr, names = {}, values = {}) {
  const updated = item ? deepClone(item) : {};
  if (!updateExpr) return updated;

  // Split into SET / REMOVE / ADD clauses
  const clauseRegex = /\b(SET|REMOVE|ADD|DELETE)\b/gi;
  const matches = [...updateExpr.matchAll(clauseRegex)];
  for (let idx = 0; idx < matches.length; idx++) {
    const clauseType = matches[idx][1].toUpperCase();
    const start = matches[idx].index + matches[idx][0].length;
    const end = idx + 1 < matches.length ? matches[idx + 1].index : updateExpr.length;
    const body = updateExpr.slice(start, end).trim();

    if (clauseType === 'SET') {
      // Split by commas outside parentheses
      const assignments = [];
      let depth = 0;
      let cur = '';
      for (const ch of body) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) {
          assignments.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      if (cur.trim()) assignments.push(cur.trim());

      for (const assign of assignments) {
        const eqIdx = assign.indexOf('=');
        const pathTok = assign.slice(0, eqIdx).trim();
        const rhs = assign.slice(eqIdx + 1).trim();
        const targetPath = resolveName(pathTok, names);
        const val = evalUpdateRhs(rhs, updated, names, values);
        setAttr(updated, targetPath, val);
      }
    } else if (clauseType === 'REMOVE') {
      const paths = body.split(',').map((s) => s.trim()).filter(Boolean);
      for (const p of paths) {
        removeAttr(updated, resolveName(p, names));
      }
    } else if (clauseType === 'ADD') {
      const parts = body.split(',').map((s) => s.trim()).filter(Boolean);
      for (const part of parts) {
        const [pTok, valTok] = part.split(/\s+/);
        const targetPath = resolveName(pTok, names);
        const curVal = getAttr(updated, targetPath) ?? 0;
        const delta = values[valTok];
        setAttr(updated, targetPath, curVal + delta);
      }
    }
  }

  return updated;
}

function evalUpdateRhs(rhs, item, names, values) {
  const trimmed = rhs.trim();
  const ifNotExistsMatch = trimmed.match(/^if_not_exists\s*\(\s*([^,]+)\s*,\s*([^)]+)\s*\)$/i);
  if (ifNotExistsMatch) {
    const existing = getAttr(item, resolveName(ifNotExistsMatch[1].trim(), names));
    if (existing !== undefined) return existing;
    return resolveValue(ifNotExistsMatch[2].trim(), item, names, values);
  }

  // Handle arithmetic: a + b or a - b
  const arithMatch = trimmed.match(/^(.+?)\s*([+-])\s*(.+)$/);
  if (arithMatch) {
    const leftVal = evalUpdateRhs(arithMatch[1], item, names, values);
    const rightVal = evalUpdateRhs(arithMatch[3], item, names, values);
    return arithMatch[2] === '+'
      ? Number(leftVal ?? 0) + Number(rightVal ?? 0)
      : Number(leftVal ?? 0) - Number(rightVal ?? 0);
  }

  return resolveValue(trimmed, item, names, values);
}

function makeAwsError(name, message, extra = {}) {
  const err = new Error(message);
  err.name = name;
  Object.assign(err, extra);
  return err;
}

export class LocalDynamoDocumentClient {
  constructor({ filePath = null, persist = true } = {}) {
    this.filePath = filePath;
    this.persist = Boolean(persist && filePath);
    this.items = new Map();
    if (this.persist) {
      this._loadFromDisk();
    }
  }

  _loadFromDisk() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.items)) {
          this.items.clear();
          for (const item of parsed.items) {
            this.items.set(makeKey(item.PK, item.SK), item);
          }
        }
      }
    } catch {
      this.items.clear();
    }
  }

  _saveToDisk() {
    if (!this.persist) return;
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    const payload = JSON.stringify({
      updatedAt: new Date().toISOString(),
      items: Array.from(this.items.values())
    }, null, 2);
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  reset() {
    this.items.clear();
    if (this.persist && fs.existsSync(this.filePath)) {
      fs.unlinkSync(this.filePath);
    }
  }

  async send(command) {
    const cmdName = command?.constructor?.name || '';
    const input = command?.input || command;

    switch (cmdName) {
      case 'GetCommand':
        return this._handleGet(input);
      case 'PutCommand':
        return this._handlePut(input);
      case 'UpdateCommand':
        return this._handleUpdate(input);
      case 'DeleteCommand':
        return this._handleDelete(input);
      case 'QueryCommand':
        return this._handleQuery(input);
      case 'BatchWriteCommand':
        return this._handleBatchWrite(input);
      case 'TransactWriteCommand':
        return this._handleTransactWrite(input);
      default:
        throw new Error(`Unsupported command in LocalDynamoDocumentClient: ${cmdName}`);
    }
  }

  _handleGet(input) {
    const key = makeKey(input.Key.PK, input.Key.SK);
    const found = this.items.get(key);
    return { Item: found ? deepClone(found) : undefined };
  }

  _handlePut(input) {
    const key = makeKey(input.Item.PK, input.Item.SK);
    const existing = this.items.get(key);
    if (input.ConditionExpression) {
      const ok = evaluateCondition(
        input.ConditionExpression,
        existing,
        input.ExpressionAttributeNames,
        input.ExpressionAttributeValues
      );
      if (!ok) {
        throw makeAwsError('ConditionalCheckFailedException', 'The conditional request failed');
      }
    }
    this.items.set(key, deepClone(input.Item));
    this._saveToDisk();
    return {};
  }

  _handleUpdate(input) {
    const key = makeKey(input.Key.PK, input.Key.SK);
    const existing = this.items.get(key);
    if (input.ConditionExpression) {
      const ok = evaluateCondition(
        input.ConditionExpression,
        existing,
        input.ExpressionAttributeNames,
        input.ExpressionAttributeValues
      );
      if (!ok) {
        throw makeAwsError('ConditionalCheckFailedException', 'The conditional request failed');
      }
    }
    const base = existing ? deepClone(existing) : { PK: input.Key.PK, SK: input.Key.SK };
    const updated = applyUpdateExpression(
      base,
      input.UpdateExpression,
      input.ExpressionAttributeNames,
      input.ExpressionAttributeValues
    );
    this.items.set(key, updated);
    this._saveToDisk();
    return {
      Attributes: input.ReturnValues === 'ALL_NEW' ? deepClone(updated) : undefined
    };
  }

  _handleDelete(input) {
    const key = makeKey(input.Key.PK, input.Key.SK);
    const existing = this.items.get(key);
    if (input.ConditionExpression) {
      const ok = evaluateCondition(
        input.ConditionExpression,
        existing,
        input.ExpressionAttributeNames,
        input.ExpressionAttributeValues
      );
      if (!ok) {
        throw makeAwsError('ConditionalCheckFailedException', 'The conditional request failed');
      }
    }
    this.items.delete(key);
    this._saveToDisk();
    return {};
  }

  _handleQuery(input) {
    const indexCfg = input.IndexName ? GSI_MAP[input.IndexName] : { pk: 'PK', sk: 'SK' };
    if (!indexCfg) {
      throw new Error(`Unknown index: ${input.IndexName}`);
    }

    const names = input.ExpressionAttributeNames || {};
    const values = input.ExpressionAttributeValues || {};

    // Parse KeyConditionExpression by splitting on AND
    const keyParts = (input.KeyConditionExpression || '').split(/\bAND\b/i).map((s) => s.trim()).filter(Boolean);

    let results = Array.from(this.items.values()).filter((item) => {
      if (item[indexCfg.pk] === undefined) return false;
      for (const cond of keyParts) {
        if (!evaluateCondition(cond, item, names, values)) {
          return false;
        }
      }
      return true;
    });

    // Sort by index sort key (or PK if no SK)
    const skAttr = indexCfg.sk;
    const forward = input.ScanIndexForward !== false;
    results.sort((a, b) => {
      const sa = String(a[skAttr] ?? '');
      const sb = String(b[skAttr] ?? '');
      if (sa === sb) return 0;
      return forward ? (sa < sb ? -1 : 1) : (sa > sb ? -1 : 1);
    });

    // Apply ExclusiveStartKey if present
    if (input.ExclusiveStartKey) {
      const startPk = input.ExclusiveStartKey.PK;
      const startSk = input.ExclusiveStartKey.SK;
      const idx = results.findIndex((it) => it.PK === startPk && it.SK === startSk);
      if (idx >= 0) {
        results = results.slice(idx + 1);
      }
    }

    // Apply FilterExpression (like DynamoDB, applied after KeyCondition & sort)
    if (input.FilterExpression) {
      results = results.filter((item) =>
        evaluateCondition(input.FilterExpression, item, names, values)
      );
    }

    let lastEvaluatedKey;
    if (input.Limit && results.length > input.Limit) {
      const sliced = results.slice(0, input.Limit);
      const last = sliced[sliced.length - 1];
      lastEvaluatedKey = {
        PK: last.PK,
        SK: last.SK,
        ...(input.IndexName ? {
          [indexCfg.pk]: last[indexCfg.pk],
          [indexCfg.sk]: last[indexCfg.sk]
        } : {})
      };
      results = sliced;
    }

    return {
      Items: results.map(deepClone),
      Count: results.length,
      LastEvaluatedKey: lastEvaluatedKey
    };
  }

  _handleBatchWrite(input) {
    const reqsByTable = input.RequestItems || {};
    for (const requests of Object.values(reqsByTable)) {
      for (const req of requests) {
        if (req.PutRequest) {
          const item = req.PutRequest.Item;
          this.items.set(makeKey(item.PK, item.SK), deepClone(item));
        } else if (req.DeleteRequest) {
          const k = req.DeleteRequest.Key;
          this.items.delete(makeKey(k.PK, k.SK));
        }
      }
    }
    this._saveToDisk();
    return { UnprocessedItems: {} };
  }

  /**
   * Executes TransactWriteItems atomically:
   * 1. Validates no duplicate item targets exist in the same transaction.
   * 2. Evaluates EVERY ConditionExpression against pre-transaction state.
   * 3. If any fails, throws TransactionCanceledException without mutating anything.
   * 4. Otherwise applies all writes and persists atomically.
   */
  _handleTransactWrite(input) {
    const transactItems = input.TransactItems || [];
    const seenKeys = new Set();
    const cancellationReasons = [];
    let hasFailure = false;

    const stagedWrites = [];

    for (const entry of transactItems) {
      if (entry.Put) {
        const { Item, ConditionExpression, ExpressionAttributeNames, ExpressionAttributeValues } = entry.Put;
        const key = makeKey(Item.PK, Item.SK);
        if (seenKeys.has(key)) {
          throw makeAwsError('TransactionCanceledException', 'Transaction cannot operate on the same item twice');
        }
        seenKeys.add(key);
        const existing = this.items.get(key);
        const ok = ConditionExpression
          ? evaluateCondition(ConditionExpression, existing, ExpressionAttributeNames, ExpressionAttributeValues)
          : true;
        if (!ok) {
          hasFailure = true;
          cancellationReasons.push({ Code: 'ConditionalCheckFailed', Message: 'The conditional request failed' });
        } else {
          cancellationReasons.push({ Code: 'None' });
          stagedWrites.push({ type: 'put', key, item: deepClone(Item) });
        }
      } else if (entry.Update) {
        const { Key, UpdateExpression, ConditionExpression, ExpressionAttributeNames, ExpressionAttributeValues } = entry.Update;
        const key = makeKey(Key.PK, Key.SK);
        if (seenKeys.has(key)) {
          throw makeAwsError('TransactionCanceledException', 'Transaction cannot operate on the same item twice');
        }
        seenKeys.add(key);
        const existing = this.items.get(key);
        const ok = ConditionExpression
          ? evaluateCondition(ConditionExpression, existing, ExpressionAttributeNames, ExpressionAttributeValues)
          : true;
        if (!ok) {
          hasFailure = true;
          cancellationReasons.push({ Code: 'ConditionalCheckFailed', Message: 'The conditional request failed' });
        } else {
          cancellationReasons.push({ Code: 'None' });
          const base = existing ? deepClone(existing) : { PK: Key.PK, SK: Key.SK };
          const updated = applyUpdateExpression(base, UpdateExpression, ExpressionAttributeNames, ExpressionAttributeValues);
          stagedWrites.push({ type: 'put', key, item: updated });
        }
      } else if (entry.Delete) {
        const { Key, ConditionExpression, ExpressionAttributeNames, ExpressionAttributeValues } = entry.Delete;
        const key = makeKey(Key.PK, Key.SK);
        if (seenKeys.has(key)) {
          throw makeAwsError('TransactionCanceledException', 'Transaction cannot operate on the same item twice');
        }
        seenKeys.add(key);
        const existing = this.items.get(key);
        const ok = ConditionExpression
          ? evaluateCondition(ConditionExpression, existing, ExpressionAttributeNames, ExpressionAttributeValues)
          : true;
        if (!ok) {
          hasFailure = true;
          cancellationReasons.push({ Code: 'ConditionalCheckFailed', Message: 'The conditional request failed' });
        } else {
          cancellationReasons.push({ Code: 'None' });
          stagedWrites.push({ type: 'delete', key });
        }
      } else if (entry.ConditionCheck) {
        const { Key, ConditionExpression, ExpressionAttributeNames, ExpressionAttributeValues } = entry.ConditionCheck;
        const key = makeKey(Key.PK, Key.SK);
        if (seenKeys.has(key)) {
          throw makeAwsError('TransactionCanceledException', 'Transaction cannot operate on the same item twice');
        }
        seenKeys.add(key);
        const existing = this.items.get(key);
        const ok = evaluateCondition(ConditionExpression, existing, ExpressionAttributeNames, ExpressionAttributeValues);
        if (!ok) {
          hasFailure = true;
          cancellationReasons.push({ Code: 'ConditionalCheckFailed', Message: 'The conditional request failed' });
        } else {
          cancellationReasons.push({ Code: 'None' });
        }
      }
    }

    if (hasFailure) {
      throw makeAwsError('TransactionCanceledException', 'Transaction cancelled, please refer cancellation reasons for specific reasons', {
        CancellationReasons: cancellationReasons
      });
    }

    // All conditions satisfied — commit atomically
    for (const op of stagedWrites) {
      if (op.type === 'put') {
        this.items.set(op.key, op.item);
      } else if (op.type === 'delete') {
        this.items.delete(op.key);
      }
    }
    this._saveToDisk();
    return {};
  }
}
