import { describe, expect, it } from 'vitest';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { WinterShelfStack } from '../lib/winter-shelf-stack.js';

describe('Day 1 infrastructure', () => {
  it('keeps photos private, data retained, and all routes authenticated', () => {
    const app = new App({ context: { webOrigins: 'http://localhost:5173', campusId: 'campus-001' } });
    const stack = new WinterShelfStack(app, 'TestShelf');
    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::DynamoDB::Table', 8);
    template.hasResourceProperties('AWS::DynamoDB::Table', { KeySchema: [{ AttributeName: 'copyId', KeyType: 'HASH' }], GlobalSecondaryIndexes: Match.arrayWith([Match.objectLike({IndexName:'geoCell-createdAt'})]) });
    template.hasResourceProperties('AWS::DynamoDB::Table', { KeySchema: [{ AttributeName: 'loanId', KeyType: 'HASH' }], GlobalSecondaryIndexes: Match.arrayWith([Match.objectLike({ IndexName: 'borrowerId-createdAt' }), Match.objectLike({ IndexName: 'ownerId-createdAt' }), Match.objectLike({ IndexName: 'copyId-createdAt' })]) });
    template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
    });
    template.hasResource('AWS::DynamoDB::Table', { DeletionPolicy: 'Retain' });
    template.hasResourceProperties('AWS::Cognito::UserPoolClient', { GenerateSecret: false, PreventUserExistenceErrors: 'ENABLED' });
    template.hasResourceProperties('AWS::Cognito::UserPoolClient', { AllowedOAuthFlowsUserPoolClient: false, CallbackURLs: Match.absent() });
    const routes = template.findResources('AWS::ApiGatewayV2::Route');
    expect(Object.keys(routes)).toHaveLength(43);
    for (const resource of Object.values(routes)) {
      if (['GET /locations/suggestions', 'POST /locations/selection'].includes(resource.Properties.RouteKey)) {
        expect(resource.Properties.AuthorizationType).toBe('NONE');
      } else {
        expect(resource.Properties.AuthorizationType).toBe('JWT');
        expect(resource.Properties.AuthorizationScopes).toEqual(['aws.cognito.signin.user.admin']);
      }
    }
    template.hasResourceProperties('AWS::Lambda::Function', { ReservedConcurrentExecutions: Match.absent(), Timeout: 15 });
    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', { RouteSettings: { 'GET /locations/suggestions': { ThrottlingBurstLimit: 6, ThrottlingRateLimit: 3 }, 'POST /locations/selection': { ThrottlingBurstLimit: 6, ThrottlingRateLimit: 3 } } });
    const lookupRouteIds = Object.entries(routes).filter(([, resource]) => ['GET /locations/suggestions', 'POST /locations/selection'].includes(resource.Properties.RouteKey)).map(([id]) => id);
    const stage = Object.values(template.findResources('AWS::ApiGatewayV2::Stage'))[0];
    expect(stage.DependsOn).toEqual(expect.arrayContaining(lookupRouteIds));
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', { CorsConfiguration: Match.objectLike({ AllowOrigins: Match.arrayWith(['http://localhost:5173']) }) });
    template.hasResourceProperties('AWS::DynamoDB::Table', { KeySchema: [{ AttributeName: 'copyId', KeyType: 'HASH' }, { AttributeName: 'userId', KeyType: 'RANGE' }], GlobalSecondaryIndexes: Match.arrayWith([Match.objectLike({ IndexName: 'userId-joinedAt' })]) });
    template.resourceCountIs('AWS::Scheduler::ScheduleGroup', 2);
    template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', { MaximumEventAgeInSeconds: 3600, MaximumRetryAttempts: 2, DestinationConfig: { OnFailure: { Destination: Match.anyValue() } } });
    template.hasResourceProperties('AWS::DynamoDB::Table', { KeySchema: [{ AttributeName: 'loanId', KeyType: 'HASH' }], StreamSpecification: { StreamViewType: 'NEW_AND_OLD_IMAGES' } });
    template.hasResourceProperties('AWS::IAM::Policy', { PolicyDocument: Match.objectLike({ Statement: Match.arrayWith([Match.objectLike({ Action: ['scheduler:CreateSchedule', 'scheduler:UpdateSchedule', 'scheduler:DeleteSchedule'] })]) }) });
    template.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1);
    template.hasResourceProperties('AWS::CloudFront::Distribution', { DistributionConfig: Match.objectLike({
      DefaultRootObject: 'index.html', DefaultCacheBehavior: Match.objectLike({ ViewerProtocolPolicy: 'redirect-to-https' }),
    }) });
  }, 180000);
});
