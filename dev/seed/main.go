// seed는 로컬 테스트용 S3 서버에 탐색 테스트 데이터를 만든다.
//
//	go run ./dev/seed                      # dev-bucket에 기본 구조 + large/ 아래 10만 개
//	go run ./dev/seed -count 20000         # large/ 아래 개수 지정
//
// 접속 정보 기본값은 dev/s3/compose.yaml의 테스트 값이다.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"

	"s3-explorer/internal/profile"
	"s3-explorer/internal/s3client"
)

func main() {
	endpoint := flag.String("endpoint", "http://localhost:8333", "S3 endpoint")
	ak := flag.String("access-key", "s3explorer-dev", "access key")
	sk := flag.String("secret-key", "s3explorer-dev-secret", "secret key")
	bucket := flag.String("bucket", "dev-bucket", "버킷 이름")
	count := flag.Int("count", 100000, "large/ 아래에 만들 객체 수")
	workers := flag.Int("workers", 64, "동시 업로드 수")
	incomplete := flag.Int("incomplete", 0, "0보다 크면 이 수만큼 미완료 멀티파트 업로드만 만들고 끝낸다")
	flag.Parse()

	p := profile.Profile{Name: "seed", Kind: profile.KindCompatible, Endpoint: *endpoint, PathStyle: true, AccessKeyID: *ak}
	p.Normalize()
	ctx := context.Background()
	c, err := s3client.New(ctx, p, *sk)
	if err != nil {
		log.Fatal(err)
	}

	if *incomplete > 0 {
		// "미완료 업로드" 화면 확인용: 파트 하나만 올리고 완료하지 않은 업로드를 만든다
		for i := 0; i < *incomplete; i++ {
			key := fmt.Sprintf("incomplete/upload-%03d.bin", i)
			up, err := c.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{Bucket: aws.String(*bucket), Key: aws.String(key)})
			if err != nil {
				log.Fatalf("미완료 업로드 생성 실패: %v", err)
			}
			_, err = c.UploadPart(ctx, &s3.UploadPartInput{Bucket: aws.String(*bucket), Key: aws.String(key), UploadId: up.UploadId,
				PartNumber: aws.Int32(1), Body: strings.NewReader(strings.Repeat("p", 1024))})
			if err != nil {
				log.Fatalf("파트 업로드 실패: %v", err)
			}
		}
		log.Printf("버킷 %s에 미완료 멀티파트 업로드 %d개를 만들었습니다", *bucket, *incomplete)
		return
	}

	for _, b := range []string{*bucket, "empty-bucket", "logs-2026"} {
		_, err := c.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String(b)})
		var owned *types.BucketAlreadyOwnedByYou
		var exists *types.BucketAlreadyExists
		if err != nil && !errors.As(err, &owned) && !errors.As(err, &exists) && !strings.Contains(err.Error(), "BucketAlreadyExists") {
			log.Fatalf("버킷 %s 생성 실패: %v", b, err)
		}
	}

	small := map[string]string{
		"README.txt":                          "S3 Explorer 테스트 데이터",
		"docs/guide.md":                       "# 안내\n",
		"docs/images/logo.svg":                `<svg xmlns="http://www.w3.org/2000/svg"/>`,
		"docs/한글 파일 이름.txt":                   "한글 키 테스트",
		"photos/2026/11/IMG_0001.jpg":         strings.Repeat("x", 2048),
		"photos/2026/11/IMG_0002.jpg":         strings.Repeat("y", 4096),
		"empty-folder/":                       "",
		"special chars/a+b=c&d (1).txt":       "특수 문자 키",
		"deep/a/b/c/d/e/f/g/h/i/j/k/leaf.txt": "깊은 경로",
	}
	for k, v := range small {
		put(ctx, c, *bucket, k, v)
	}
	for i := 0; i < 30; i++ {
		put(ctx, c, "logs-2026", fmt.Sprintf("app/2026-11-%02d.log", i%30+1), strings.Repeat("log line\n", i+1))
	}

	if *count > 0 {
		start := time.Now()
		var done atomic.Int64
		jobs := make(chan int)
		var wg sync.WaitGroup
		for w := 0; w < *workers; w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for i := range jobs {
					put(ctx, c, *bucket, fmt.Sprintf("large/object-%06d.dat", i), "")
					if n := done.Add(1); n%10000 == 0 {
						log.Printf("large/ %d/%d (%s)", n, *count, time.Since(start).Round(time.Second))
					}
				}
			}()
		}
		for i := 0; i < *count; i++ {
			jobs <- i
		}
		close(jobs)
		wg.Wait()
		log.Printf("large/ %d개 완료 (%s)", *count, time.Since(start).Round(time.Second))
	}
	log.Printf("완료: 버킷 %s, empty-bucket, logs-2026", *bucket)
}

func put(ctx context.Context, c *s3.Client, bucket, key, body string) {
	_, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String(key), Body: strings.NewReader(body)})
	if err != nil {
		log.Fatalf("%s/%s 업로드 실패: %v", bucket, key, err)
	}
}
