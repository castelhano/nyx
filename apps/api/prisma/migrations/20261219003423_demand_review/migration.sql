-- CreateEnum
CREATE TYPE "DemandReviewStatus" AS ENUM ('DRAFT', 'CONFIRMED');

-- CreateEnum
CREATE TYPE "DemandDecisionAction" AS ENUM ('TRIP', 'LINE', 'DISCARD');

-- CreateTable
CREATE TABLE "transit_demand_reviews" (
    "id" TEXT NOT NULL,
    "operator" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "status" "DemandReviewStatus" NOT NULL DEFAULT 'DRAFT',
    "result" JSONB NOT NULL,
    "runAt" TIMESTAMP(3) NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transit_demand_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transit_demand_review_decisions" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "validationIds" TEXT[],
    "action" "DemandDecisionAction" NOT NULL,
    "cittatiTripId" TEXT,
    "tripVehicle" TEXT,
    "tripPlannedAt" INTEGER,
    "lineCode" TEXT,
    "direction" "RouteDirection",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transit_demand_review_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transit_line_demand_daily" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "direction" "RouteDirection" NOT NULL,
    "hour" INTEGER NOT NULL,
    "boardings" INTEGER NOT NULL,
    "noGps" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "transit_line_demand_daily_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "transit_demand_reviews_operator_day_key" ON "transit_demand_reviews"("operator", "day");

-- CreateIndex
CREATE INDEX "transit_demand_review_decisions_reviewId_idx" ON "transit_demand_review_decisions"("reviewId");

-- CreateIndex
CREATE INDEX "transit_line_demand_daily_lineId_day_idx" ON "transit_line_demand_daily"("lineId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "transit_line_demand_daily_reviewId_lineId_direction_hour_no_key" ON "transit_line_demand_daily"("reviewId", "lineId", "direction", "hour", "noGps");

-- AddForeignKey
ALTER TABLE "transit_demand_review_decisions" ADD CONSTRAINT "transit_demand_review_decisions_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "transit_demand_reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transit_line_demand_daily" ADD CONSTRAINT "transit_line_demand_daily_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "transit_demand_reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transit_line_demand_daily" ADD CONSTRAINT "transit_line_demand_daily_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "transit_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;
