-- CreateTable
CREATE TABLE "oracle_quote" (
    "symbol" TEXT NOT NULL,
    "quote" TEXT,
    "claimed_at" TIMESTAMP(6) NOT NULL,

    CONSTRAINT "oracle_quote_pkey" PRIMARY KEY ("symbol")
);
