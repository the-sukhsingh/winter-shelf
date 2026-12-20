import { fileURLToPath } from 'node:url';
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import { S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { DynamoEventSource, SqsDlq } from 'aws-cdk-lib/aws-lambda-event-sources';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import { SqsDestination } from 'aws-cdk-lib/aws-lambda-destinations';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { CfnStage, CorsHttpMethod, HttpApi, HttpMethod, HttpNoneAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpUserPoolAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';

export class WinterShelfStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);
    const origins = String(this.node.tryGetContext('webOrigins')).split(',').map(s => s.trim()).filter(Boolean);
    const website = new s3.Bucket(this, 'Website', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED, removalPolicy: RemovalPolicy.RETAIN,
    });
    const distribution = new cloudfront.Distribution(this, 'WebsiteCdn', {
      defaultRootObject: 'index.html', priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: S3BucketOrigin.withOriginAccessControl(website),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        compress: true,
      },
    });
    origins.push(`https://${distribution.distributionDomainName}`);
    new CfnOutput(this, 'WebsiteUrl', { value: `https://${distribution.distributionDomainName}` });
    new CfnOutput(this, 'WebsiteBucket', { value: website.bucketName });
    new CfnOutput(this, 'WebsiteDistributionId', { value: distribution.distributionId });
    const campusId = String(this.node.tryGetContext('campusId') ?? 'campus-001');
    const table = (name: string, key: string) => new dynamodb.Table(this, name, {
      partitionKey: { name: key, type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: RemovalPolicy.RETAIN,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      ...(name === 'BookCopies' ? { stream: dynamodb.StreamViewType.KEYS_ONLY } : {}),
      ...(name === 'Loans' ? { stream: dynamodb.StreamViewType.NEW_AND_OLD_IMAGES } : {}),
    });
    const journey = new dynamodb.Table(this, 'BookJourney', {
      partitionKey: { name: 'copyId', type: dynamodb.AttributeType.STRING }, sortKey: { name: 'entryId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST, removalPolicy: RemovalPolicy.RETAIN,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
    });
    const waitlist = new dynamodb.Table(this, 'Waitlist', { partitionKey: { name: 'copyId', type: dynamodb.AttributeType.STRING }, sortKey: { name: 'userId', type: dynamodb.AttributeType.STRING }, billingMode: dynamodb.BillingMode.PAY_PER_REQUEST, removalPolicy: RemovalPolicy.RETAIN, pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true } });
    waitlist.addGlobalSecondaryIndex({ indexName: 'userId-joinedAt', partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING }, sortKey: { name: 'joinedAt', type: dynamodb.AttributeType.STRING } });
    const users = table('Users', 'userId');
    const books = table('BookCopies', 'copyId');
    const loans = table('Loans', 'loanId');
    const wishes = table('Wishes', 'wishId');
    const notifications = table('Notifications', 'notificationId');
    const alerts = table('Alerts', 'notificationId');
    alerts.addGlobalSecondaryIndex({ indexName: 'userId-createdAt', partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING }, sortKey: { name: 'createdAt', type: dynamodb.AttributeType.STRING } });
    for (const field of ['campusId', 'userId', 'titleKey', 'stateKey']) wishes.addGlobalSecondaryIndex({ indexName: `${field}-createdAt`, partitionKey: { name: field, type: dynamodb.AttributeType.STRING }, sortKey: { name: 'createdAt', type: dynamodb.AttributeType.STRING } });
    notifications.addGlobalSecondaryIndex({ indexName: 'userId-createdAt', partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING }, sortKey: { name: 'createdAt', type: dynamodb.AttributeType.STRING } });
    for (const field of ['borrowerId', 'ownerId', 'copyId']) loans.addGlobalSecondaryIndex({
      indexName: `${field}-createdAt`, partitionKey: { name: field, type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'createdAt', type: dynamodb.AttributeType.STRING },
    });
    for (const field of ['campusId', 'ownerId', 'titleKey', 'stateKey', 'geoCell']) books.addGlobalSecondaryIndex({
      indexName: `${field}-createdAt`, partitionKey: { name: field, type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'createdAt', type: dynamodb.AttributeType.STRING },
    });
    const photos = new s3.Bucket(this, 'BookPhotos', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED, removalPolicy: RemovalPolicy.RETAIN,
      cors: [{ allowedOrigins: origins, allowedMethods: [s3.HttpMethods.POST, s3.HttpMethods.GET], allowedHeaders: ['*'], maxAge: 3600 }],
      lifecycleRules: [{ abortIncompleteMultipartUploadAfter: Duration.days(1) }],
    });
    const pool = new cognito.UserPool(this, 'Students', {
      selfSignUpEnabled: true, signInAliases: { email: true }, autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      passwordPolicy: { minLength: 10, requireDigits: true, requireLowercase: true, requireUppercase: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY, removalPolicy: RemovalPolicy.RETAIN,
    });
    const client = pool.addClient('WebClient', { generateSecret: false, disableOAuth: true, authFlows: { userSrp: true }, preventUserExistenceErrors: true });
    const handler = new NodejsFunction(this, 'BooksApi', {
      entry: fileURLToPath(new URL('../functions/api.ts', import.meta.url)),
      runtime: lambda.Runtime.NODEJS_22_X, handler: 'handler', memorySize: 256, timeout: Duration.seconds(20),
      bundling: { minify: true, sourceMap: true, externalModules: [] },
      logGroup: new logs.LogGroup(this, 'ApiLogs', { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY }),
      environment: { WAITLIST_TABLE: waitlist.tableName, ALERTS_TABLE: alerts.tableName, JOURNEY_TABLE: journey.tableName, WISHES_TABLE: wishes.tableName, NOTIFICATIONS_TABLE: notifications.tableName, USERS_TABLE: users.tableName, BOOKS_TABLE: books.tableName, LOANS_TABLE: loans.tableName, PHOTOS_BUCKET: photos.bucketName, CAMPUS_ID: campusId, NODE_OPTIONS: '--enable-source-maps' },
    });
    waitlist.grantReadWriteData(handler);
    alerts.grantReadWriteData(handler);
    wishes.grantReadWriteData(handler); notifications.grantReadWriteData(handler);
    const matchWorker = new NodejsFunction(this, 'DiscoveryWorker', {
      entry: fileURLToPath(new URL('../functions/discovery-stream.ts', import.meta.url)), runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'handler', memorySize: 256, timeout: Duration.seconds(60), bundling: { minify: true, externalModules: [] },
      environment: { BOOKS_TABLE: books.tableName, USERS_TABLE: users.tableName, WISHES_TABLE: wishes.tableName, NOTIFICATIONS_TABLE: notifications.tableName, CAMPUS_ID: campusId },
      logGroup: new logs.LogGroup(this, 'DiscoveryLogs', { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY }),
    });
    users.grantReadData(matchWorker); books.grantReadData(matchWorker); wishes.grantReadWriteData(matchWorker); notifications.grantWriteData(matchWorker);
    const matchFailures = new sqs.Queue(this, 'DiscoveryFailures', { retentionPeriod: Duration.days(14), encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true });
    matchWorker.addEventSource(new DynamoEventSource(books, { startingPosition: lambda.StartingPosition.LATEST, batchSize: 10, retryAttempts: 3, bisectBatchOnError: true, reportBatchItemFailures: true, onFailure: new SqsDlq(matchFailures) }));
    const waitlistFailures = new sqs.Queue(this, 'WaitlistFailures', { retentionPeriod: Duration.days(14), encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true });
    const offerGroup = new scheduler.CfnScheduleGroup(this, 'WaitlistOfferGroup', { name: `${id.toLowerCase()}-waitlist-offers` });
    const offerRole = new iam.Role(this, 'WaitlistOfferSchedulerRole', { assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com', { conditions: { StringEquals: { 'aws:SourceAccount': this.account }, ArnEquals: { 'aws:SourceArn': offerGroup.attrArn } } }) });
    const waitlistWorker = new NodejsFunction(this, 'WaitlistWorker', {
      entry: fileURLToPath(new URL('../functions/waitlist-stream.ts', import.meta.url)), runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'handler', timeout: Duration.seconds(60), memorySize: 256, bundling: { minify: true, externalModules: [] },
      retryAttempts: 2, maxEventAge: Duration.hours(1), onFailure: new SqsDestination(waitlistFailures),
      environment: { USERS_TABLE: users.tableName, OFFER_SCHEDULE_GROUP: offerGroup.ref, OFFER_SCHEDULER_ROLE: offerRole.roleArn, OFFER_FAILURES_ARN: waitlistFailures.queueArn, BOOKS_TABLE: books.tableName, WAITLIST_TABLE: waitlist.tableName, ALERTS_TABLE: alerts.tableName, CAMPUS_ID: campusId },
      logGroup: new logs.LogGroup(this, 'WaitlistLogs', { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY }),
    });
    books.grantReadWriteData(waitlistWorker); waitlist.grantReadWriteData(waitlistWorker); users.grantReadData(waitlistWorker); alerts.grantWriteData(waitlistWorker);
    waitlistWorker.grantInvoke(offerRole); waitlistFailures.grantSendMessages(offerRole);
    waitlistWorker.addToRolePolicy(new iam.PolicyStatement({ actions: ['scheduler:CreateSchedule', 'scheduler:UpdateSchedule'], resources: [this.formatArn({ service: 'scheduler', resource: 'schedule', resourceName: `${offerGroup.ref}/ws-offer-*` })] }));
    waitlistWorker.addToRolePolicy(new iam.PolicyStatement({ actions: ['iam:PassRole'], resources: [offerRole.roleArn], conditions: { StringEquals: { 'iam:PassedToService': 'scheduler.amazonaws.com' } } }));
    new CfnOutput(this, 'WaitlistOfferScheduleGroup', { value: offerGroup.ref });
    waitlistWorker.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:ConditionCheckItem'], resources: [books.tableArn, waitlist.tableArn] }));
    waitlistWorker.addEventSource(new DynamoEventSource(books, { startingPosition: lambda.StartingPosition.LATEST, batchSize: 10, retryAttempts: 3, bisectBatchOnError: true, reportBatchItemFailures: true, onFailure: new SqsDlq(waitlistFailures) }));
    new CfnOutput(this, 'WaitlistWorkerArn', { value: waitlistWorker.functionArn });
    journey.grantReadWriteData(handler);
    const reminderFailures = new sqs.Queue(this, 'ReminderFailures', { retentionPeriod: Duration.days(14), encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true });
    const group = new scheduler.CfnScheduleGroup(this, 'ReminderGroup', { name: `${id.toLowerCase()}-loan-reminders` });
    const reminderWorker = new NodejsFunction(this, 'ReminderWorker', {
      entry: fileURLToPath(new URL('../functions/reminders.ts', import.meta.url)), runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'handler', timeout: Duration.seconds(30), memorySize: 256, bundling: { minify: true, externalModules: [] },
      retryAttempts: 2, maxEventAge: Duration.hours(1), onFailure: new SqsDestination(reminderFailures),
      environment: { USERS_TABLE: users.tableName, LOANS_TABLE: loans.tableName, ALERTS_TABLE: alerts.tableName, CAMPUS_ID: campusId },
      logGroup: new logs.LogGroup(this, 'ReminderLogs', { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY }),
    });
    users.grantReadData(reminderWorker); loans.grantReadData(reminderWorker);
    reminderWorker.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:ConditionCheckItem'], resources: [loans.tableArn] }));
    alerts.grantWriteData(reminderWorker);
    const schedulerRole = new iam.Role(this, 'ReminderSchedulerRole', { assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com', { conditions: { StringEquals: { 'aws:SourceAccount': this.account }, ArnEquals: { 'aws:SourceArn': group.attrArn } } }) });
    reminderWorker.grantInvoke(schedulerRole); reminderFailures.grantSendMessages(schedulerRole);
    const planner = new NodejsFunction(this, 'ReminderPlanner', {
      entry: fileURLToPath(new URL('../functions/reminder-planner.ts', import.meta.url)), runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'handler', timeout: Duration.seconds(60), memorySize: 256, bundling: { minify: true, externalModules: [] },
      environment: { LOANS_TABLE: loans.tableName, CAMPUS_ID: campusId, SCHEDULE_GROUP: group.ref, REMINDER_ARN: reminderWorker.functionArn, SCHEDULER_ROLE_ARN: schedulerRole.roleArn, FAILURES_ARN: reminderFailures.queueArn },
      logGroup: new logs.LogGroup(this, 'PlannerLogs', { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY }),
    });
    loans.grantReadData(planner);
    planner.addToRolePolicy(new iam.PolicyStatement({ actions: ['scheduler:CreateSchedule', 'scheduler:UpdateSchedule', 'scheduler:DeleteSchedule'], resources: [this.formatArn({ service: 'scheduler', resource: 'schedule', resourceName: `${group.ref}/ws-*` })] }));
    planner.addToRolePolicy(new iam.PolicyStatement({ actions: ['iam:PassRole'], resources: [schedulerRole.roleArn], conditions: { StringEquals: { 'iam:PassedToService': 'scheduler.amazonaws.com' } } }));
    planner.addEventSource(new DynamoEventSource(loans, { startingPosition: lambda.StartingPosition.TRIM_HORIZON, batchSize: 10, retryAttempts: 3, bisectBatchOnError: true, reportBatchItemFailures: true, onFailure: new SqsDlq(reminderFailures) }));
    new CfnOutput(this, 'ReminderScheduleGroup', { value: group.ref });
    new CfnOutput(this, 'ReminderWorkerArn', { value: reminderWorker.functionArn });
    new CfnOutput(this, 'ReminderPlannerArn', { value: planner.functionArn });
    handler.addToRolePolicy(new iam.PolicyStatement({ actions: ['geo-places:Geocode'], resources: ['*'], conditions: { StringEquals: { 'aws:RequestedRegion': this.region } } }));
    users.grantReadWriteData(handler);
    books.grantReadWriteData(handler);
    loans.grantReadWriteData(handler);
    photos.grantRead(handler);
    photos.grantPut(handler);
    const api = new HttpApi(this, 'Api', {
      corsPreflight: { allowOrigins: origins, allowMethods: [CorsHttpMethod.GET, CorsHttpMethod.POST, CorsHttpMethod.PUT], allowHeaders: ['Authorization', 'Content-Type'], maxAge: Duration.hours(1) },
      defaultAuthorizer: new HttpUserPoolAuthorizer('StudentAuthorizer', pool, { userPoolClients: [client] }),
    });
    const integration = new HttpLambdaIntegration('BooksIntegration', handler);
    const locationLookup = new NodejsFunction(this, 'LocationLookup', {
      entry: fileURLToPath(new URL('../functions/location-suggestions.ts', import.meta.url)),
      runtime: lambda.Runtime.NODEJS_22_X, handler: 'handler', memorySize: 256, timeout: Duration.seconds(15),
      bundling: { minify: true, externalModules: [] },
      logGroup: new logs.LogGroup(this, 'LocationLookupLogs', { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY }),
    });
    locationLookup.addToRolePolicy(new iam.PolicyStatement({ actions: ['geo-places:Autocomplete', 'geo-places:Geocode', 'geo-places:GetPlace'], resources: ['*'], conditions: { StringEquals: { 'aws:RequestedRegion': this.region } } }));
    const lookupIntegration = new HttpLambdaIntegration('LocationLookupIntegration', locationLookup);
    const lookupRoutes = [
      ...api.addRoutes({ path: '/locations/suggestions', methods: [HttpMethod.GET], integration: lookupIntegration, authorizer: new HttpNoneAuthorizer() }),
      ...api.addRoutes({ path: '/locations/selection', methods: [HttpMethod.POST], integration: lookupIntegration, authorizer: new HttpNoneAuthorizer() }),
    ];
    api.defaultStage!.node.addDependency(...lookupRoutes);
    (api.defaultStage!.node.defaultChild as CfnStage).addPropertyOverride('RouteSettings', {
      'GET /locations/suggestions': { ThrottlingBurstLimit: 6, ThrottlingRateLimit: 3 },
      'POST /locations/selection': { ThrottlingBurstLimit: 6, ThrottlingRateLimit: 3 },
    });
    for (const [path, methods] of [
      ['/books/{copyId}/waitlist', [HttpMethod.GET, HttpMethod.POST]], ['/books/{copyId}/waitlist/leave', [HttpMethod.POST]], ['/me/waitlist', [HttpMethod.GET]],
      ['/me/notification-preferences', [HttpMethod.GET, HttpMethod.PUT]],
      ['/me/alerts', [HttpMethod.GET]], ['/alerts/{notificationId}/read', [HttpMethod.POST]],
      ['/books/{copyId}/journey', [HttpMethod.GET]], ['/loans/{loanId}/journey-note', [HttpMethod.POST]],
      ['/wishes', [HttpMethod.GET, HttpMethod.POST]], ['/me/wishes', [HttpMethod.GET]], ['/me/notifications', [HttpMethod.GET]],
      ['/wishes/{wishId}/close', [HttpMethod.POST]], ['/wishes/{wishId}/reopen', [HttpMethod.POST]], ['/notifications/{notificationId}/read', [HttpMethod.POST]],
      ['/me', [HttpMethod.GET, HttpMethod.PUT]], ['/books', [HttpMethod.GET, HttpMethod.POST]],
      ['/books/{copyId}/location', [HttpMethod.PUT]], ['/books/{copyId}', [HttpMethod.GET]], ['/me/books', [HttpMethod.GET]], ['/uploads/presign', [HttpMethod.POST]],
      ['/books/nearby', [HttpMethod.POST]], ['/loans', [HttpMethod.POST]], ['/loans/{loanId}', [HttpMethod.GET]],
      ['/me/loans', [HttpMethod.GET]], ['/me/incoming', [HttpMethod.GET]],
      ...['extension-request', 'extension-approve', 'extension-decline', 'approve', 'decline', 'cancel', 'pickup-code', 'pickup', 'return', 'pickup-proposal', 'pickup-agreement'].map(action => [`/loans/{loanId}/${action}`, [HttpMethod.POST]] as [string, HttpMethod[]]),
    ] as [string, HttpMethod[]][]) api.addRoutes({ path, methods, integration, authorizationScopes: ['aws.cognito.signin.user.admin'] });
    new CfnOutput(this, 'ApiUrl', { value: api.apiEndpoint });
    new CfnOutput(this, 'UserPoolId', { value: pool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: client.userPoolClientId });
    new CfnOutput(this, 'Region', { value: this.region });
    new CfnOutput(this, 'PhotosBucket', { value: photos.bucketName });
  }
}
