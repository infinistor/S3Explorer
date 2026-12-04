package objects

import (
	"context"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"

	"s3-explorer/internal/i18n"
)

// 복제·인벤토리(JSON 편집)와 서버 액세스 로그(입력 창) 설정

// normalizeReplication은 복제 규칙을 검사하고, 빠진 값은 S3가 요구하는 기본값으로 채운다.
//   - Filter·Prefix가 모두 없으면 버킷 전체 대상(빈 Prefix 필터)
//   - Filter를 쓰는 규칙(V2)은 DeleteMarkerReplication·Priority가 필요하므로 없으면 Disabled·순서대로 채움
//
// Role(IAM 역할 ARN)은 SDK가 필수로 검사하므로 비어 있으면 안내한다.
func normalizeReplication(doc *types.ReplicationConfiguration) error {
	if strings.TrimSpace(aws.ToString(doc.Role)) == "" {
		return i18n.New("\"Role\"(복제에 쓸 IAM 역할 ARN)이 필요합니다. 역할을 쓰지 않는 S3 호환 스토리지는 \"arn:aws:iam::000000000000:role/replication\"처럼 형식만 맞춘 값을 넣으세요")
	}
	if len(doc.Rules) == 0 {
		return i18n.New("\"Rules\"에 규칙이 하나도 없습니다. 설정을 지우려면 내용을 모두 지우고 저장하세요")
	}
	for i := range doc.Rules {
		r := &doc.Rules[i]
		switch r.Status {
		case types.ReplicationRuleStatusEnabled, types.ReplicationRuleStatusDisabled:
		default:
			return i18n.Errorf("%d번째 규칙의 Status는 \"Enabled\" 또는 \"Disabled\"여야 합니다", i+1)
		}
		if r.Destination == nil || strings.TrimSpace(aws.ToString(r.Destination.Bucket)) == "" {
			return i18n.Errorf("%d번째 규칙에 Destination.Bucket(대상 버킷 ARN)이 없습니다", i+1)
		}
		if r.Filter == nil && r.Prefix == nil {
			r.Filter = &types.ReplicationRuleFilter{Prefix: aws.String("")}
		}
		if r.Filter != nil {
			if r.DeleteMarkerReplication == nil {
				r.DeleteMarkerReplication = &types.DeleteMarkerReplication{Status: types.DeleteMarkerReplicationStatusDisabled}
			}
			if r.Priority == nil {
				r.Priority = aws.Int32(int32(i + 1))
			}
		}
	}
	return nil
}

// normalizeInventory는 인벤토리 설정을 검사하고 기본값(사용, 현재 버전만, 매일)을 채운다.
func normalizeInventory(cfgs []types.InventoryConfiguration) error {
	seen := map[string]bool{}
	for i := range cfgs {
		ic := &cfgs[i]
		id := strings.TrimSpace(aws.ToString(ic.Id))
		switch {
		case id == "":
			return i18n.Errorf("%d번째 설정에 Id가 없습니다", i+1)
		case seen[id]:
			return i18n.Errorf("Id가 중복됩니다: %s", id)
		}
		seen[id] = true
		ic.Id = aws.String(id)
		d := ic.Destination
		if d == nil || d.S3BucketDestination == nil || aws.ToString(d.S3BucketDestination.Bucket) == "" {
			return i18n.Errorf("%s: Destination.S3BucketDestination.Bucket(대상 버킷 ARN)이 없습니다", id)
		}
		if d.S3BucketDestination.Format == "" {
			return i18n.Errorf("%s: Destination.S3BucketDestination.Format(CSV, ORC, Parquet)이 없습니다", id)
		}
		if ic.IsEnabled == nil {
			ic.IsEnabled = aws.Bool(true)
		}
		if ic.IncludedObjectVersions == "" {
			ic.IncludedObjectVersions = types.InventoryIncludedObjectVersionsCurrent
		}
		if ic.Schedule == nil {
			ic.Schedule = &types.InventorySchedule{Frequency: types.InventoryFrequencyDaily}
		}
	}
	return nil
}

// saveInventory는 인벤토리 설정 목록을 저장한다. 목록에 있는 설정은 저장(덮어쓰기)하고, 서버에만 있는 ID는 지운다.
func saveInventory(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, cfgs []types.InventoryConfiguration) error {
	current, err := listInventory(ctx, c, opt, bucket)
	if err != nil && !isNotConfigured(err) {
		return err
	}
	keep := map[string]bool{}
	for i := range cfgs {
		ic := cfgs[i]
		keep[aws.ToString(ic.Id)] = true
		if _, err := c.PutBucketInventoryConfiguration(ctx, &s3.PutBucketInventoryConfigurationInput{
			Bucket: aws.String(bucket), Id: ic.Id, InventoryConfiguration: &ic,
		}, opt); err != nil {
			return i18n.Errorf("%s 저장 실패: %w", aws.ToString(ic.Id), err)
		}
	}
	for _, ic := range current {
		id := aws.ToString(ic.Id)
		if keep[id] {
			continue
		}
		if _, err := c.DeleteBucketInventoryConfiguration(ctx, &s3.DeleteBucketInventoryConfigurationInput{Bucket: aws.String(bucket), Id: ic.Id}, opt); err != nil && !isNotConfigured(err) {
			return i18n.Errorf("%s 삭제 실패: %w", id, err)
		}
	}
	return nil
}

// PutBucketLogging은 서버 액세스 로그를 대상 버킷·접두어로 켠다. 대상 버킷이 비면 로그를 끈다.
func PutBucketLogging(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, l BucketLogging) error {
	status := &types.BucketLoggingStatus{}
	if t := strings.TrimSpace(l.TargetBucket); t != "" {
		status.LoggingEnabled = &types.LoggingEnabled{TargetBucket: aws.String(t), TargetPrefix: aws.String(l.TargetPrefix)}
	}
	_, err := c.PutBucketLogging(ctx, &s3.PutBucketLoggingInput{Bucket: aws.String(bucket), BucketLoggingStatus: status}, opt)
	return err
}
