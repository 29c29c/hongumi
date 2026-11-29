"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { currentUser, SESSION_COOKIE } from "@/lib/auth";
import { execute, publicError, type CommandResult } from "@/lib/commands";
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
  let result: CommandResult;
  try {
    const jar = await cookies();
    result = await execute(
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
  } catch (e) {
    return { error: publicError(e) };
  }
  revalidatePath("/", "layout");
  // Revoking the current session also makes /settings redirect during the
  // refreshed server render. Set the destination on the server so that the
  // password-success message survives that render.
  if (result.logout && result.redirect) redirect(result.redirect);
  return {
    message: result.message,
    redirect: result.redirect,
    invitation: result.invitation,
  };
}
