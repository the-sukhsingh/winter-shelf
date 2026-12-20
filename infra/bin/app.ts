import { App } from 'aws-cdk-lib';
import { WinterShelfStack } from '../lib/winter-shelf-stack.js';
const app = new App();
new WinterShelfStack(app, 'WinterShelf', { env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION ?? 'ap-south-1' } });
