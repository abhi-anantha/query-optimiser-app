import { bucketDefinitionsClient } from "@dynatrace-sdk/client-bucket-management";

export default async function () {
  const definitions = await bucketDefinitionsClient.getDefinitions({ addFields: ["estimatedUncompressedBytes"] });
  return {
    fetchedAt: new Date().toISOString(),
    buckets: definitions.buckets.map((bucket) => ({
      bucketName: bucket.bucketName,
      table: bucket.table,
      retentionDays: bucket.retentionDays ?? null,
      includedQueryLimitDays: bucket.includedQueryLimitDays ?? null,
      storedGiB: typeof bucket.estimatedUncompressedBytes === "number" &&
        Number.isFinite(bucket.estimatedUncompressedBytes) && bucket.estimatedUncompressedBytes >= 0
        ? bucket.estimatedUncompressedBytes / 1073741824 : null,
    })),
  };
}
