export class PlanError extends Error {
  constructor(code, message, status = 422, details = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function assertFact(condition, code, message, details = {}) {
  if (!condition) throw new PlanError(code, message, 422, details);
}

export function conflict(condition, code, message, details = {}) {
  if (!condition) throw new PlanError(code, message, 409, details);
}

export function lookup(value, label) {
  if (value === undefined) throw new PlanError('NOT_FOUND', label + '不存在', 404);
  return value;
}

export function fields(value, required, label) {
  assertFact(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === required.length
    && required.every(key => Object.hasOwn(value, key)), 'FIELDS', label + '字段有误', { required });
}

export function identifier(value, label) {
  assertFact(typeof value === 'string' && /^[A-Z][A-Z0-9-]{1,23}$/.test(value),
    'IDENTIFIER', label + '格式有误');
  return value;
}

export function number(value, label, minimum, maximum) {
  assertFact(Number.isSafeInteger(value) && value >= minimum && value <= maximum,
    'NUMBER', label + '超出允许范围', { minimum, maximum });
  return value;
}

export function label(value, name, maximum = 80) {
  assertFact(typeof value === 'string' && value.trim().length > 0
    && value.trim().length <= maximum && !/[\u0000-\u001f\u007f]/.test(value),
  'TEXT', name + '不能为空、超长或含控制字符');
  return value.trim();
}

export function select(value, choices, name) {
  assertFact(choices.includes(value), 'CHOICE', name + '超出允许范围', { choices });
  return value;
}
