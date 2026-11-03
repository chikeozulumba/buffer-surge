import { z } from "zod";

export const signUpSchema = z.object({
  name: z.string().trim().min(1, "Enter your full name.").max(100, "Use 100 characters or fewer."),
  email: z.email("Enter a valid email address."),
  password: z
    .string()
    .min(8, "Use at least 8 characters.")
    .max(128, "Use 128 characters or fewer."),
});

export const signInSchema = z.object({
  email: z.email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
});

export type FieldErrors = Record<string, string[]>;

export function parseForm<T extends z.ZodType>(
  schema: T,
  form: HTMLFormElement,
): { data: z.infer<T>; errors?: undefined } | { data?: undefined; errors: FieldErrors } {
  const result = schema.safeParse(Object.fromEntries(new FormData(form)));
  if (result.success) return { data: result.data };
  const { fieldErrors } = z.flattenError(result.error);
  return { errors: fieldErrors as FieldErrors };
}
