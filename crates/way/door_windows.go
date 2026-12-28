package main

import (
	"context"
	"net"

	"github.com/tailscale/go-winio"
)

func dial(ctx context.Context, at string) (net.Conn, error) { return winio.DialPipeContext(ctx, at) }
