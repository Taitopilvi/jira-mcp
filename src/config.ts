import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';

export interface AppSecrets {
  jiraBaseUrl?: string;
}

let cachedSecrets: AppSecrets | undefined;

export async function getSecrets(): Promise<AppSecrets> {
  if (cachedSecrets) return cachedSecrets;

  const secretArn = process.env.SECRET_ARN;
  if (!secretArn) throw new Error('SECRET_ARN is not configured');

  const result = await new SecretsManagerClient({}).send(
    new GetSecretValueCommand({ SecretId: secretArn }),
  );
  if (!result.SecretString) throw new Error('The configured secret has no SecretString');

  const value = JSON.parse(result.SecretString) as Partial<AppSecrets>;
  cachedSecrets = {
    jiraBaseUrl: value.jiraBaseUrl,
  };
  return cachedSecrets;
}

export function resetSecretsForTests(): void {
  cachedSecrets = undefined;
}
