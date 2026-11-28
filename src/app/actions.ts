"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { currentUser, SESSION_COOKIE } from "@/lib/auth";
import { execute, publicError } from "@/lib/commands";
export type FormState = {
  error?: string;
  message?: string;
  redirect?: string;
  invitation?: string;
};
export async function submit(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const jar = await cookies();
    const result = await execute(
      String(formData.get("_command")),
      Object.fromEntries(formData),
      await currentUser(),
      jar.get(SESSION_COOKIE)?.value,
    );
    if (result.session)
      jar.set(SESSION_COOKIE, result.session.token, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.APP_URL?.startsWith("https:") === true,
        path: "/",
        expires: result.session.expiresAt,
      });
    if (result.logout) jar.delete(SESSION_COOKIE);
    revalidatePath("/", "layout");
    return {
      message: result.message,
      redirect: result.redirect,
      invitation: result.invitation,
    };
  } catch (e) {
    return { error: publicError(e) };
  }
}
