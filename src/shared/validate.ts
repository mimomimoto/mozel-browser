// A small runtime schema library. The main process parses every IPC payload with one of these schemas before a handler
// sees it. No dependencies, strict objects (unknown keys are rejected), and parse() always returns a new value, never
// the input object.

export class ValidationError extends Error {
  readonly path: string;
  constructor(message: string, path: string) {
    super(`${path}: ${message}`);
    this.name = 'ValidationError';
    this.path = path;
  }
}

export interface Schema<T> {
  readonly parse: (value: unknown, path?: string) => T;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

type OptionalKeys<S> = {
  [K in keyof S]: S[K] extends Schema<infer T> ? (undefined extends T ? K : never) : never;
}[keyof S];

type Simplify<T> = { [K in keyof T]: T[K] } & {};

type ObjectOutput<S extends Record<string, Schema<unknown>>> = Simplify<
  { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & {
    [K in OptionalKeys<S>]?: Exclude<Infer<S[K]>, undefined>;
  }
>;

function fail(path: string, message: string): never {
  throw new ValidationError(message, path);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export const v = {
  string(opts: { min?: number; max?: number; pattern?: RegExp } = {}): Schema<string> {
    return {
      parse(value, path = '$') {
        if (typeof value !== 'string') fail(path, 'expected a string');
        if (opts.min !== undefined && value.length < opts.min) fail(path, `expected at least ${opts.min} characters`);
        if (opts.max !== undefined && value.length > opts.max) fail(path, `expected at most ${opts.max} characters`);
        if (opts.pattern && !opts.pattern.test(value)) fail(path, 'does not match the expected pattern');
        return value;
      },
    };
  },

  number(opts: { int?: boolean; min?: number; max?: number } = {}): Schema<number> {
    return {
      parse(value, path = '$') {
        if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, 'expected a finite number');
        if (opts.int && !Number.isInteger(value)) fail(path, 'expected an integer');
        if (opts.min !== undefined && value < opts.min) fail(path, `expected >= ${opts.min}`);
        if (opts.max !== undefined && value > opts.max) fail(path, `expected <= ${opts.max}`);
        return value;
      },
    };
  },

  boolean(): Schema<boolean> {
    return {
      parse(value, path = '$') {
        if (typeof value !== 'boolean') fail(path, 'expected a boolean');
        return value;
      },
    };
  },

  literal<const T extends string | number | boolean>(expected: T): Schema<T> {
    return {
      parse(value, path = '$') {
        if (value !== expected) fail(path, `expected ${JSON.stringify(expected)}`);
        return expected;
      },
    };
  },

  enum<const T extends readonly [string, ...string[]]>(values: T): Schema<T[number]> {
    return {
      parse(value, path = '$') {
        if (typeof value !== 'string' || !values.includes(value)) {
          fail(path, `expected one of ${values.map((x) => JSON.stringify(x)).join(', ')}`);
        }
        return value;
      },
    };
  },

  optional<T>(inner: Schema<T>): Schema<T | undefined> {
    return {
      parse(value, path = '$') {
        if (value === undefined) return undefined;
        return inner.parse(value, path);
      },
    };
  },

  nullable<T>(inner: Schema<T>): Schema<T | null> {
    return {
      parse(value, path = '$') {
        if (value === null) return null;
        return inner.parse(value, path);
      },
    };
  },

  array<T>(item: Schema<T>, opts: { max?: number } = {}): Schema<T[]> {
    return {
      parse(value, path = '$') {
        if (!Array.isArray(value)) fail(path, 'expected an array');
        if (opts.max !== undefined && value.length > opts.max) fail(path, `expected at most ${opts.max} items`);
        return value.map((entry, i) => item.parse(entry, `${path}[${i}]`));
      },
    };
  },

  object<S extends Record<string, Schema<unknown>>>(shape: S): Schema<ObjectOutput<S>> {
    const keys = Object.keys(shape);
    return {
      parse(value, path = '$') {
        if (!isPlainObject(value)) fail(path, 'expected an object');
        for (const key of Object.keys(value)) {
          if (!Object.prototype.hasOwnProperty.call(shape, key)) fail(`${path}.${key}`, 'unexpected key');
        }
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          const parsed = (shape[key] as Schema<unknown>).parse(value[key], `${path}.${key}`);
          if (parsed !== undefined) out[key] = parsed;
        }
        return out as ObjectOutput<S>;
      },
    };
  },

  union<const T extends readonly [Schema<unknown>, ...Schema<unknown>[]]>(
    schemas: T,
  ): Schema<Infer<T[number]>> {
    return {
      parse(value, path = '$') {
        const errors: string[] = [];
        for (const schema of schemas) {
          try {
            return schema.parse(value, path) as Infer<T[number]>;
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
          }
        }
        return fail(path, `no variant matched (${errors.join(' | ')})`);
      },
    };
  },

  /** Taken as it is: something of a page's own that is only given back to it. */
  unknown(): Schema<unknown> {
    return { parse: (value) => value };
  },

  /** Accepts `undefined` only: for channels that take no payload. */
  void(): Schema<undefined> {
    return {
      parse(value, path = '$') {
        if (value !== undefined) fail(path, 'expected no payload');
        return undefined;
      },
    };
  },
};
