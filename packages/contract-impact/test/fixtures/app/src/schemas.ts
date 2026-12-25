import { z } from "zod";

export const statusSchema = z.enum(["active", "inactive"]);

export const userSchema = z.object({
  id: z.string(),
  name: z.string(),
  age: z.number().int().optional(),
  status: statusSchema.optional(),
  nickname: z.string().optional(),
  legacyCode: z.string().optional()
});

export type User = z.infer<typeof userSchema>;

export type Category = { title: string; children?: Category[] };

export const categorySchema: z.ZodType<Category> = z.object({
  title: z.string(),
  children: z.array(z.lazy(() => categorySchema)).optional()
});
