import { LambdaClient } from "@aws-sdk/client-lambda";
import { S3Client } from "@aws-sdk/client-s3";

const region = process.env.AWS_REGION || "ap-south-1";

const credentials =
  process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
    ? {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      }
    : undefined;

export const lambdaClient = new LambdaClient({ region, credentials });
export const s3Client = new S3Client({ region, credentials });

export const FUNCTION_NAME = process.env.LAMBDA_FUNCTION_NAME || "gmaps-scraper";
export const S3_BUCKET = process.env.S3_BUCKET || "";

export function requireBucket(): string {
  if (!S3_BUCKET) throw new Error("S3_BUCKET env var is not set");
  return S3_BUCKET;
}
