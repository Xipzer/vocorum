//go:build !windows

package main

import (
	"context"
	"net"
)

func dial(ctx context.Context, at string) (net.Conn, error) {
	return (&net.Dialer{}).DialContext(ctx, "unix", at)
}
