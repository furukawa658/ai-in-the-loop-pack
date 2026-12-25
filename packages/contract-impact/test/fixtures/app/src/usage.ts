import { accountSchema, type Account } from "./index";

export function load(input: unknown) {
  const user = accountSchema.parse(input);
  return user.age;
}

export function checked(input: unknown) {
  const result = accountSchema.safeParse(input);
  return result.success ? result.data.age : undefined;
}

export function greet(account: Account) {
  const { nickname } = account;
  return nickname;
}

export function pick(account: Account, key: keyof Account) {
  return account[key];
}

export function registry(name: "account") {
  const schemas = { account: accountSchema };
  return schemas[name];
}
