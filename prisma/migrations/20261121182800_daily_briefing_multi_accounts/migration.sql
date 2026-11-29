-- CreateEnum
CREATE TYPE "ColdEmailStatus" AS ENUM ('DRAFT', 'SENT', 'REPLIED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "WorkArea" AS ENUM ('OFFICE', 'PERSONAL');

-- CreateEnum
CREATE TYPE "BookmarkStatus" AS ENUM ('UNREAD', 'DONE', 'SNOOZED');

-- CreateEnum
CREATE TYPE "DigestKind" AS ENUM ('WORK', 'EMAIL', 'LEARNING', 'BOOKMARKS');

-- AlterTable
ALTER TABLE "EmailMessage" ADD COLUMN     "category" TEXT,
ADD COLUMN     "coldEmailId" TEXT,
ADD COLUMN     "fromSpam" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "googleAccountId" TEXT,
ADD COLUMN     "useful" BOOLEAN;

-- AlterTable
ALTER TABLE "GoogleAccount" ADD COLUMN     "isPrimary" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "id" DROP DEFAULT;

-- CreateTable
CREATE TABLE "ColdEmail" (
    "id" TEXT NOT NULL,
    "googleAccountId" TEXT,
    "toName" TEXT NOT NULL DEFAULT '',
    "toEmail" TEXT NOT NULL,
    "company" TEXT NOT NULL DEFAULT '',
    "role" TEXT NOT NULL DEFAULT '',
    "subject" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL DEFAULT '',
    "status" "ColdEmailStatus" NOT NULL DEFAULT 'DRAFT',
    "threadId" TEXT,
    "sentAt" TIMESTAMP(3),
    "repliedAt" TIMESTAMP(3),
    "followUpAt" TIMESTAMP(3),
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ColdEmail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GitHubAccount" (
    "id" TEXT NOT NULL,
    "githubUserId" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "avatarUrl" TEXT NOT NULL DEFAULT '',
    "accessTokenEnc" TEXT NOT NULL,
    "scopes" TEXT NOT NULL DEFAULT '',
    "defaultArea" "WorkArea" NOT NULL DEFAULT 'PERSONAL',
    "lastSyncAt" TIMESTAMP(3),
    "syncProblem" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GitHubAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GitHubRepoConfig" (
    "id" TEXT NOT NULL,
    "githubAccountId" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "area" "WorkArea" NOT NULL DEFAULT 'PERSONAL',
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "nextStep" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GitHubRepoConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningResource" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "topic" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LearningResource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningGoal" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "topic" TEXT NOT NULL DEFAULT '',
    "weekOf" TEXT NOT NULL DEFAULT '',
    "done" BOOLEAN NOT NULL DEFAULT false,
    "completedAt" TIMESTAMP(3),
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LearningGoal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "XBookmark" (
    "id" TEXT NOT NULL,
    "tweetId" TEXT NOT NULL,
    "authorHandle" TEXT NOT NULL DEFAULT '',
    "authorName" TEXT NOT NULL DEFAULT '',
    "url" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "bookmarkedAt" TIMESTAMP(3),
    "category" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "actionHint" TEXT NOT NULL DEFAULT '',
    "status" "BookmarkStatus" NOT NULL DEFAULT 'UNREAD',
    "snoozedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "XBookmark_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DailyDigest" (
    "id" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "kind" "DigestKind" NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "bullets" JSONB NOT NULL,
    "meta" JSONB,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DailyDigest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ColdEmail_status_updatedAt_idx" ON "ColdEmail"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "ColdEmail_threadId_idx" ON "ColdEmail"("threadId");

-- CreateIndex
CREATE INDEX "ColdEmail_followUpAt_idx" ON "ColdEmail"("followUpAt");

-- CreateIndex
CREATE UNIQUE INDEX "GitHubAccount_githubUserId_key" ON "GitHubAccount"("githubUserId");

-- CreateIndex
CREATE INDEX "GitHubRepoConfig_area_idx" ON "GitHubRepoConfig"("area");

-- CreateIndex
CREATE UNIQUE INDEX "GitHubRepoConfig_githubAccountId_fullName_key" ON "GitHubRepoConfig"("githubAccountId", "fullName");

-- CreateIndex
CREATE INDEX "LearningResource_domain_idx" ON "LearningResource"("domain");

-- CreateIndex
CREATE INDEX "LearningResource_topic_idx" ON "LearningResource"("topic");

-- CreateIndex
CREATE INDEX "LearningGoal_done_sort_idx" ON "LearningGoal"("done", "sort");

-- CreateIndex
CREATE UNIQUE INDEX "XBookmark_tweetId_key" ON "XBookmark"("tweetId");

-- CreateIndex
CREATE INDEX "XBookmark_status_bookmarkedAt_idx" ON "XBookmark"("status", "bookmarkedAt");

-- CreateIndex
CREATE INDEX "XBookmark_category_idx" ON "XBookmark"("category");

-- CreateIndex
CREATE INDEX "DailyDigest_day_idx" ON "DailyDigest"("day");

-- CreateIndex
CREATE UNIQUE INDEX "DailyDigest_day_kind_key" ON "DailyDigest"("day", "kind");

-- CreateIndex
CREATE INDEX "EmailMessage_googleAccountId_sentAt_idx" ON "EmailMessage"("googleAccountId", "sentAt");

-- CreateIndex
CREATE INDEX "EmailMessage_coldEmailId_sentAt_idx" ON "EmailMessage"("coldEmailId", "sentAt");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleAccount_email_key" ON "GoogleAccount"("email");

-- AddForeignKey
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_googleAccountId_fkey" FOREIGN KEY ("googleAccountId") REFERENCES "GoogleAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_coldEmailId_fkey" FOREIGN KEY ("coldEmailId") REFERENCES "ColdEmail"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ColdEmail" ADD CONSTRAINT "ColdEmail_googleAccountId_fkey" FOREIGN KEY ("googleAccountId") REFERENCES "GoogleAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitHubRepoConfig" ADD CONSTRAINT "GitHubRepoConfig_githubAccountId_fkey" FOREIGN KEY ("githubAccountId") REFERENCES "GitHubAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
