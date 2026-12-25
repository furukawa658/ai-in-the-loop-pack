import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { userSchema, type User } from "./schemas";

export function UserForm({ extra }: { extra: string }) {
  const { register } = useForm<User>({ resolver: zodResolver(userSchema) });
  return (
    <form>
      <label htmlFor="age">年齢</label>
      <input id="age" type="number" {...register("age")} />
      <label>
        状態
        <select name="status">
          <option value="active">有効</option>
          <option value="inactive">無効</option>
        </select>
      </label>
      <input name={extra} />
    </form>
  );
}
