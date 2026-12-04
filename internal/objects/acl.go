package objects

import (
	"context"
	"errors"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"

	"s3-explorer/internal/i18n"
)

// 버킷·객체 ACL과 버킷 객체 소유권(Object Ownership)

// 권한 대상 유형 (Grant.Type)
const (
	GranteeUser  = "CanonicalUser"         // 정식 사용자 ID
	GranteeGroup = "Group"                 // 미리 정의된 그룹 (URI)
	GranteeEmail = "AmazonCustomerByEmail" // 이메일 주소 (일부 리전만 지원)
)

// 미리 정의된 그룹 URI
const (
	GroupAllUsers           = "http://acs.amazonaws.com/groups/global/AllUsers"
	GroupAuthenticatedUsers = "http://acs.amazonaws.com/groups/global/AuthenticatedUsers"
	GroupLogDelivery        = "http://acs.amazonaws.com/groups/s3/LogDelivery"
)

// ACLInput은 ACL 변경 요청이다. Canned가 있으면 미리 정의된 ACL로 바꾸고, 없으면 Grants로 통째로 바꾼다.
type ACLInput struct {
	Canned  string  `json:"canned"`
	OwnerID string  `json:"ownerId"` // Grants로 바꿀 때 필요 (현재 소유자 ID)
	Grants  []Grant `json:"grants"`
}

// isPublic은 공개 대상(모든 사용자·인증된 모든 AWS 사용자)에게 권한을 주는 ACL인지 본다.
func (in ACLInput) isPublic() bool {
	switch in.Canned {
	case "public-read", "public-read-write", "authenticated-read":
		return true
	}
	for _, g := range in.Grants {
		if g.Type == GranteeGroup {
			if u := strings.TrimSpace(g.URI); u == GroupAllUsers || u == GroupAuthenticatedUsers {
				return true
			}
		}
	}
	return false
}

// describeACLError는 공개 ACL이 AccessDenied로 거부됐을 때 퍼블릭 액세스 차단 때문일 수 있음을 알려 준다.
// AWS는 이 경우 원인 없이 AccessDenied만 돌려준다.
func describeACLError(err error, in ACLInput) error {
	var apiErr smithy.APIError
	if err != nil && in.isPublic() && errors.As(err, &apiErr) && apiErr.ErrorCode() == "AccessDenied" {
		return i18n.New("공개 권한(모든 사용자·인증된 모든 AWS 사용자)을 저장하지 못했습니다. 퍼블릭 액세스 차단의 BlockPublicAcls가 켜져 있으면 공개 ACL은 거부됩니다. 버킷 정보의 [퍼블릭 액세스 차단]과 AWS 계정 수준의 차단 설정을 확인하거나, 공개 권한을 빼고 저장하세요 (AccessDenied)")
	}
	return err
}

func toGrant(g types.Grant) (Grant, bool) {
	if g.Grantee == nil {
		return Grant{}, false
	}
	return Grant{
		Grantee:    granteeName(g.Grantee),
		Type:       string(g.Grantee.Type),
		ID:         aws.ToString(g.Grantee.ID),
		URI:        aws.ToString(g.Grantee.URI),
		Email:      aws.ToString(g.Grantee.EmailAddress),
		Permission: string(g.Permission),
	}, true
}

// accessControlPolicy는 Grants를 S3 요청 형식으로 바꾸고 검사한다.
func accessControlPolicy(in ACLInput) (*types.AccessControlPolicy, error) {
	if strings.TrimSpace(in.OwnerID) == "" {
		return nil, i18n.New("소유자 ID를 알 수 없어 권한을 바꿀 수 없습니다. 정보를 새로 고친 뒤 다시 시도하세요")
	}
	if len(in.Grants) > 100 {
		return nil, i18n.New("권한은 100개까지만 지정할 수 있습니다")
	}
	valid := map[types.Permission]bool{}
	for _, p := range types.Permission("").Values() {
		valid[p] = true
	}
	policy := &types.AccessControlPolicy{Owner: &types.Owner{ID: aws.String(strings.TrimSpace(in.OwnerID))}}
	for i, g := range in.Grants {
		p := types.Permission(g.Permission)
		if !valid[p] {
			return nil, i18n.Errorf("%d번째 권한의 종류를 알 수 없습니다: %s", i+1, g.Permission)
		}
		ge := &types.Grantee{Type: types.Type(g.Type)}
		switch g.Type {
		case GranteeUser:
			if strings.TrimSpace(g.ID) == "" {
				return nil, i18n.Errorf("%d번째 권한에 사용자 ID가 없습니다", i+1)
			}
			ge.ID = aws.String(strings.TrimSpace(g.ID))
		case GranteeGroup:
			if strings.TrimSpace(g.URI) == "" {
				return nil, i18n.Errorf("%d번째 권한에 그룹이 없습니다", i+1)
			}
			ge.URI = aws.String(strings.TrimSpace(g.URI))
		case GranteeEmail:
			if !strings.Contains(g.Email, "@") {
				return nil, i18n.Errorf("%d번째 권한의 이메일 주소가 올바르지 않습니다", i+1)
			}
			ge.EmailAddress = aws.String(strings.TrimSpace(g.Email))
		default:
			return nil, i18n.Errorf("%d번째 권한의 대상 유형을 알 수 없습니다: %s", i+1, g.Type)
		}
		policy.Grants = append(policy.Grants, types.Grant{Grantee: ge, Permission: p})
	}
	return policy, nil
}

// PutBucketACL은 버킷 ACL을 바꾼다.
func PutBucketACL(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket string, in ACLInput) error {
	req := &s3.PutBucketAclInput{Bucket: aws.String(bucket)}
	if in.Canned != "" {
		// log-delivery-write(로그 전달 그룹 쓰기)는 버킷용 canned ACL이지만 SDK 목록에 없어 따로 허용한다
		if in.Canned != "log-delivery-write" && !validCanned(in.Canned, types.BucketCannedACL("").Values()) {
			return i18n.Errorf("알 수 없는 ACL: %s", in.Canned)
		}
		req.ACL = types.BucketCannedACL(in.Canned)
	} else {
		policy, err := accessControlPolicy(in)
		if err != nil {
			return err
		}
		req.AccessControlPolicy = policy
	}
	_, err := c.PutBucketAcl(ctx, req, opt)
	return describeACLError(err, in)
}

// PutObjectACL은 객체(현재 버전) ACL을 바꾼다.
func PutObjectACL(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string, in ACLInput) error {
	req := &s3.PutObjectAclInput{Bucket: aws.String(bucket), Key: aws.String(key)}
	if in.Canned != "" {
		if !validCanned(in.Canned, types.ObjectCannedACL("").Values()) {
			return i18n.Errorf("알 수 없는 ACL: %s", in.Canned)
		}
		req.ACL = types.ObjectCannedACL(in.Canned)
	} else {
		policy, err := accessControlPolicy(in)
		if err != nil {
			return err
		}
		req.AccessControlPolicy = policy
	}
	_, err := c.PutObjectAcl(ctx, req, opt)
	return describeACLError(err, in)
}

func validCanned[T ~string](v string, values []T) bool {
	for _, x := range values {
		if string(x) == v {
			return true
		}
	}
	return false
}

// PutBucketOwnership은 객체 소유권 설정을 바꾼다. 빈 값이면 설정을 지운다(이전 방식: 객체 작성자 소유).
// BucketOwnerEnforced(버킷 소유자 적용)에서는 ACL이 꺼져 권한은 정책으로만 관리한다.
func PutBucketOwnership(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, ownership string) error {
	if ownership == "" {
		_, err := c.DeleteBucketOwnershipControls(ctx, &s3.DeleteBucketOwnershipControlsInput{Bucket: aws.String(bucket)}, opt)
		if isNotConfigured(err) {
			return nil
		}
		return err
	}
	if !validCanned(ownership, types.ObjectOwnership("").Values()) {
		return i18n.Errorf("알 수 없는 객체 소유권: %s", ownership)
	}
	_, err := c.PutBucketOwnershipControls(ctx, &s3.PutBucketOwnershipControlsInput{
		Bucket: aws.String(bucket),
		OwnershipControls: &types.OwnershipControls{Rules: []types.OwnershipControlsRule{
			{ObjectOwnership: types.ObjectOwnership(ownership)},
		}},
	}, opt)
	return err
}
