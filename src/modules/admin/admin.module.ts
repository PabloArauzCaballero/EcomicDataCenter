import { Module } from '@nestjs/common';
import { AdminAnalyticsController } from './admin-analytics.controller';
import { AdminIngestionController } from './admin-ingestion.controller';
import { AdminInquiriesController } from './admin-inquiries.controller';
import { AdminPaymentClaimsController } from './admin-payment-claims.controller';
import { AdminOverviewService } from './admin-overview.service';
import { AdminQualityController } from './admin-quality.controller';
import { AdminSeedsController } from './admin-seeds.controller';
import { AdminSubscriptionsController } from './admin-subscriptions.controller';
import { AdminController } from './admin.controller';
import { AnalyticsIntakeRepository } from './analytics-intake.repository';
import { AnalyticsViewRepository } from './analytics-view.repository';
import { AuditViewRepository } from './audit-view.repository';
import { DeploymentIdentity } from './deployment-identity';
import { ExternalCheckScheduler } from './external-check.scheduler';
import { HealthProbeRepository } from './health-probe.repository';
import { HealthViewRepository } from './health-view.repository';
import { IngestionStatusRepository } from './ingestion-status.repository';
import { IngestionStatusService } from './ingestion-status.service';
import { InquiryViewRepository } from './inquiry-view.repository';
import { InquiryWriteRepository } from './inquiry-write.repository';
import { MetadataViewRepository } from './metadata-view.repository';
import { OverviewRepository } from './overview.repository';
import { PublicationStateRepository } from './publication-state.repository';
import { QualityViewRepository } from './quality-view.repository';
import { SeedContextProvider } from './seed-context.provider';
import { SeedDifferenceRepository } from './seed-difference.repository';
import { SeedExecutionService } from './seed-execution.service';
import { SeedInspectionService } from './seed-inspection.service';
import { SeedLedgerRepository } from './seed-ledger.repository';
import { SeedRunRepository } from './seed-run.repository';
import { SeedPublicationService } from './seed-publication.service';
import { SiteAvailabilityService } from './site-availability.service';
import { PaymentClaimReadRepository } from './payment-claim-read.repository';
import { PaymentClaimResolutionService } from './payment-claim-resolution.service';
import { PaymentClaimRepository } from './payment-claim.repository';
import { SitePaymentClaimsController } from './site-payment-claims.controller';
import { SiteSubscriberCredentialsController } from './site-subscriber-credentials.controller';
import { SiteSubscriberMembersController } from './site-subscriber-members.controller';
import { SiteSubscriberNoticesController } from './site-subscriber-notices.controller';
import { SiteSubscriptionsController } from './site-subscriptions.controller';
import { SubscriberAccountRepository } from './subscriber-account.repository';
import { SubscriberAdminRepository } from './subscriber-admin.repository';
import { SubscriberKeyRepository } from './subscriber-key.repository';
import { SubscriberMemberRepository } from './subscriber-member.repository';
import { SubscriberNoticeRepository } from './subscriber-notice.repository';
import { SubscriberPaymentRepository } from './subscriber-payment.repository';
import { SubscriberSessionRepository } from './subscriber-session.repository';
import { SubscriberSignInService } from './subscriber-sign-in.service';

/**
 * The administrative surface: read the operation, and act on the seeds.
 *
 * It imports nothing from another module. Everything it needs about ingestion,
 * quality or metadata it reads from the database those modules own, through the
 * reader pool, and everything it changes it changes through the seed path it
 * owns itself. That boundary is enforced by the architecture gate, and it is
 * also what stops this from becoming a second implementation of ingestion
 * wearing an administrator's badge.
 */
@Module({
  controllers: [
    AdminController,
    AdminIngestionController,
    AdminSeedsController,
    AdminQualityController,
    AdminAnalyticsController,
    AdminInquiriesController,
    AdminSubscriptionsController,
    SiteSubscriptionsController,
    SitePaymentClaimsController,
    AdminPaymentClaimsController,
    SiteSubscriberCredentialsController,
    SiteSubscriberMembersController,
    SiteSubscriberNoticesController,
  ],
  providers: [
    DeploymentIdentity,
    AdminOverviewService,
    OverviewRepository,
    IngestionStatusService,
    IngestionStatusRepository,
    QualityViewRepository,
    MetadataViewRepository,
    AuditViewRepository,
    HealthViewRepository,
    HealthProbeRepository,
    SiteAvailabilityService,
    ExternalCheckScheduler,
    AnalyticsViewRepository,
    AnalyticsIntakeRepository,
    InquiryViewRepository,
    InquiryWriteRepository,
    PaymentClaimReadRepository,
    PaymentClaimRepository,
    PaymentClaimResolutionService,
    SubscriberAccountRepository,
    SubscriberAdminRepository,
    SubscriberKeyRepository,
    SubscriberMemberRepository,
    SubscriberNoticeRepository,
    SubscriberPaymentRepository,
    SubscriberSessionRepository,
    SubscriberSignInService,
    PublicationStateRepository,
    SeedContextProvider,
    SeedLedgerRepository,
    SeedRunRepository,
    SeedDifferenceRepository,
    SeedInspectionService,
    SeedExecutionService,
    SeedPublicationService,
  ],
})
export class AdminModule {}
