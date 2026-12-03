package objects

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// 미리보기: 객체 내용을 파일로 저장하지 않고 메모리로 받아 화면에 보여 준다.

// MaxPreviewBytes는 미리보기로 한 번에 받을 수 있는 최대 크기다(사용자가 [그래도 보기]를 눌러도 이 이상은 받지 않음).
const MaxPreviewBytes = 200 << 20

// Preview는 미리보기용으로 받은 객체 내용이다.
type Preview struct {
	ContentType string `json:"contentType"`
	Size        int64  `json:"size"`      // 객체 전체 크기
	Data        []byte `json:"data"`      // 받은 내용 (JSON에서는 base64)
	Truncated   bool   `json:"truncated"` // 앞부분만 받음
	TooLarge    bool   `json:"tooLarge"`  // 전체가 필요한데 한도를 넘어 받지 않음
}

// GetPreview는 객체 내용을 limit 바이트까지 받는다.
// whole이면(이미지·PDF처럼 전체가 있어야 보이는 형식) 먼저 크기를 확인하고, 한도를 넘으면 받지 않고 TooLarge로 알린다.
// whole이 아니면(텍스트) 앞부분 limit 바이트만 받는다.
func GetPreview(ctx context.Context, c *s3.Client, opt func(*s3.Options), bucket, key string, limit int64, whole bool) (Preview, error) {
	if limit <= 0 || limit > MaxPreviewBytes {
		limit = MaxPreviewBytes
	}
	if whole {
		head, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)}, opt)
		if err != nil {
			return Preview{}, err
		}
		size := aws.ToInt64(head.ContentLength)
		if size > limit {
			return Preview{ContentType: aws.ToString(head.ContentType), Size: size, TooLarge: true}, nil
		}
	}

	in := &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)}
	if !whole {
		in.Range = aws.String(fmt.Sprintf("bytes=0-%d", limit-1))
	}
	out, err := c.GetObject(ctx, in, opt)
	if err != nil {
		if isInvalidRange(err) { // 빈 객체에 Range를 주면 416
			return Preview{Data: []byte{}}, nil
		}
		return Preview{}, err
	}
	defer out.Body.Close()

	// 서버가 Range를 무시하고 전체를 보내도 limit까지만 읽는다
	data, err := io.ReadAll(io.LimitReader(out.Body, limit))
	if err != nil {
		return Preview{}, err
	}
	size := totalSize(aws.ToString(out.ContentRange), aws.ToInt64(out.ContentLength))
	if size < int64(len(data)) {
		size = int64(len(data))
	}
	return Preview{
		ContentType: aws.ToString(out.ContentType),
		Size:        size,
		Data:        data,
		Truncated:   size > int64(len(data)),
	}, nil
}

// totalSize는 "bytes 0-99/1234" 형식의 Content-Range에서 전체 크기를 읽는다. 없으면 Content-Length를 쓴다.
func totalSize(contentRange string, contentLength int64) int64 {
	if i := strings.LastIndexByte(contentRange, '/'); i >= 0 {
		if n, err := strconv.ParseInt(contentRange[i+1:], 10, 64); err == nil {
			return n
		}
	}
	return contentLength
}

func isInvalidRange(err error) bool {
	var ae interface{ ErrorCode() string }
	return errors.As(err, &ae) && ae.ErrorCode() == "InvalidRange"
}
