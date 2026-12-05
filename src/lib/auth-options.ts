import { loginSchema } from "@/validators";
import type { AuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { db } from "@/db";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { toXOnly } from "./utils";
import { getAdminPubkey } from "@/lib/backend/admin-key";

// NextAuth reads NEXTAUTH_SECRET itself at runtime (JWT session signing); nothing is needed at
// build time.
export const authOptions: AuthOptions = {
  providers: [
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        pubkey: { label: "Pubkey", type: "text" },
        nonce: { label: "Nonce", type: "text" },
        signature: { label: "Signature", type: "text" },
      },
      async authorize(credentials) {
        const { pubkey, nonce, signature } = loginSchema.parse(credentials);

        const challengeRecord = await db.challenge.findUnique({
          where: { nonce },
        });

        if (!challengeRecord) {
          throw new Error("Invalid nonce");
        }

        if (challengeRecord.pubkey !== pubkey) {
          throw new Error("Wrong pubkey");
        }

        if (new Date() > challengeRecord.expiry) {
          throw new Error("Challenge expired");
        }

        let isValid = false;
        try {
          isValid = schnorr.verify(
            hex.decode(signature),
            new TextEncoder().encode(`${nonce} ${pubkey}`),
            toXOnly(hex.decode(pubkey))
          );
        } catch {
          isValid = false;
        }

        if (!isValid) {
          throw new Error("Invalid signature");
        }

        try {
          await db.challenge.delete({ where: { nonce } });
        } catch {
          // P2025: record not found — already consumed, treat as expired
          throw new Error("Challenge already consumed");
        }

        const existingAccount = await db.account.findUnique({
          where: { pubkey },
        });

        if (!existingAccount) {
          throw new Error("Account not found");
        }

        return { id: pubkey, pubkey, username: existingAccount.username };
      },
    }),
  ],
  pages: {
    signIn: "/login",
  },
  session: {
    strategy: "jwt",
    maxAge: 60 * 60 * 24, // 24h
  },
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.pubkey = user.pubkey;
        token.username = user.username;
      }

      // The admin is whoever logs in with the key behind ADMIN_PUBKEY (public key only: the server
      // never holds the admin's private key). Missing/invalid ADMIN_PUBKEY → nobody is admin.
      const adminPubkey = getAdminPubkey();
      token.isAdmin = adminPubkey !== null && adminPubkey === token.pubkey;

      return token;
    },
    async session({ session, token }) {
      session.user.pubkey = token.pubkey ?? "";
      session.user.username = token.username ?? "";
      session.user.isAdmin = token.isAdmin ?? false;

      return session;
    },
  },
};
