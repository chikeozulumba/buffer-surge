import { z } from "zod";

/** The words a user types to confirm deleting their account. */
export const DELETE_ACCOUNT_PHRASE = "delete my account";

/** DELETE /api/account: the typed confirmation, checked again on the server. */
export const deleteAccountRequest = z.object({ confirm: z.literal(DELETE_ACCOUNT_PHRASE) });
export type DeleteAccountRequest = z.infer<typeof deleteAccountRequest>;
