-- CreateEnum
CREATE TYPE "ConversationType" AS ENUM ('FARMER_AGENT', 'ASSIGNMENT', 'AGENT_COORDINATOR', 'FARMER_ORGANISATION', 'ADMIN_SUPPORT');

-- CreateEnum
CREATE TYPE "MessageKind" AS ENUM ('TEXT', 'IMAGE', 'DOCUMENT', 'VOICE_NOTE', 'CALL_EVENT', 'SYSTEM');

-- CreateEnum
CREATE TYPE "MessageStatus" AS ENUM ('SENT', 'DELIVERED', 'READ');

-- CreateEnum
CREATE TYPE "CallStatus" AS ENUM ('RINGING', 'ACTIVE', 'ENDED', 'REJECTED', 'MISSED', 'FAILED', 'CANCELLED');

-- CreateTable
CREATE TABLE "mobile_conversations" (
    "id" TEXT NOT NULL,
    "type" "ConversationType" NOT NULL,
    "directKey" TEXT,
    "title" TEXT,
    "farmId" TEXT,
    "createdById" TEXT NOT NULL,
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastMessagePreview" TEXT,
    "lastMessageKind" "MessageKind",
    "lastMessageSenderId" TEXT,
    "auditMetadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mobile_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_conversation_participants" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "role" "MobileRole" NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastDeliveredAt" TIMESTAMP(3),
    "lastReadAt" TIMESTAMP(3),
    "muted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "mobile_conversation_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_message_attachments" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "uploaderAccountId" TEXT NOT NULL,
    "kind" "MessageKind" NOT NULL,
    "storageDriver" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "durationMs" INTEGER,
    "waveform" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_message_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_messages" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "senderAccountId" TEXT NOT NULL,
    "clientId" TEXT,
    "kind" "MessageKind" NOT NULL DEFAULT 'TEXT',
    "body" TEXT,
    "attachmentId" TEXT,
    "metadata" JSONB,
    "status" "MessageStatus" NOT NULL DEFAULT 'SENT',
    "deliveredAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_call_sessions" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "callerAccountId" TEXT NOT NULL,
    "calleeAccountId" TEXT NOT NULL,
    "status" "CallStatus" NOT NULL DEFAULT 'RINGING',
    "mediaMode" TEXT NOT NULL DEFAULT 'WEBRTC_AUDIO',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "durationSec" INTEGER NOT NULL DEFAULT 0,
    "endReason" TEXT,
    "auditMetadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_call_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_device_tokens" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "deviceName" TEXT,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_device_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_messaging_audit_logs" (
    "id" TEXT NOT NULL,
    "actorAccountId" TEXT NOT NULL,
    "conversationId" TEXT,
    "action" TEXT NOT NULL,
    "targetAccountId" TEXT,
    "metadata" JSONB,
    "ipAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_messaging_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mobile_conversations_directKey_key" ON "mobile_conversations"("directKey");

-- CreateIndex
CREATE INDEX "mobile_conversations_lastMessageAt_idx" ON "mobile_conversations"("lastMessageAt" DESC);

-- CreateIndex
CREATE INDEX "mobile_conversations_farmId_idx" ON "mobile_conversations"("farmId");

-- CreateIndex
CREATE INDEX "mobile_conversation_participants_accountId_idx" ON "mobile_conversation_participants"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_conversation_participants_conversationId_accountId_key" ON "mobile_conversation_participants"("conversationId", "accountId");

-- CreateIndex
CREATE INDEX "mobile_message_attachments_conversationId_createdAt_idx" ON "mobile_message_attachments"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "mobile_message_attachments_uploaderAccountId_idx" ON "mobile_message_attachments"("uploaderAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_messages_attachmentId_key" ON "mobile_messages"("attachmentId");

-- CreateIndex
CREATE INDEX "mobile_messages_conversationId_createdAt_id_idx" ON "mobile_messages"("conversationId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "mobile_messages_senderAccountId_idx" ON "mobile_messages"("senderAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_messages_conversationId_senderAccountId_clientId_key" ON "mobile_messages"("conversationId", "senderAccountId", "clientId");

-- CreateIndex
CREATE INDEX "mobile_call_sessions_conversationId_createdAt_idx" ON "mobile_call_sessions"("conversationId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "mobile_call_sessions_callerAccountId_createdAt_idx" ON "mobile_call_sessions"("callerAccountId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "mobile_call_sessions_calleeAccountId_createdAt_idx" ON "mobile_call_sessions"("calleeAccountId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "mobile_device_tokens_token_key" ON "mobile_device_tokens"("token");

-- CreateIndex
CREATE INDEX "mobile_device_tokens_accountId_idx" ON "mobile_device_tokens"("accountId");

-- CreateIndex
CREATE INDEX "mobile_messaging_audit_logs_actorAccountId_createdAt_idx" ON "mobile_messaging_audit_logs"("actorAccountId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "mobile_messaging_audit_logs_conversationId_createdAt_idx" ON "mobile_messaging_audit_logs"("conversationId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "mobile_conversations" ADD CONSTRAINT "mobile_conversations_farmId_fkey" FOREIGN KEY ("farmId") REFERENCES "mobile_farms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_conversation_participants" ADD CONSTRAINT "mobile_conversation_participants_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "mobile_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_conversation_participants" ADD CONSTRAINT "mobile_conversation_participants_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "mobile_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_message_attachments" ADD CONSTRAINT "mobile_message_attachments_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "mobile_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_message_attachments" ADD CONSTRAINT "mobile_message_attachments_uploaderAccountId_fkey" FOREIGN KEY ("uploaderAccountId") REFERENCES "mobile_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_messages" ADD CONSTRAINT "mobile_messages_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "mobile_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_messages" ADD CONSTRAINT "mobile_messages_senderAccountId_fkey" FOREIGN KEY ("senderAccountId") REFERENCES "mobile_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_messages" ADD CONSTRAINT "mobile_messages_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES "mobile_message_attachments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_call_sessions" ADD CONSTRAINT "mobile_call_sessions_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "mobile_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_call_sessions" ADD CONSTRAINT "mobile_call_sessions_callerAccountId_fkey" FOREIGN KEY ("callerAccountId") REFERENCES "mobile_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_call_sessions" ADD CONSTRAINT "mobile_call_sessions_calleeAccountId_fkey" FOREIGN KEY ("calleeAccountId") REFERENCES "mobile_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_device_tokens" ADD CONSTRAINT "mobile_device_tokens_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "mobile_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

