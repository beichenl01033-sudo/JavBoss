package scrape

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"javboss/internal/util"
)

type codeGroup string

const (
	censoredGroup   codeGroup = "censored"
	uncensoredGroup codeGroup = "uncensored"
	fc2Group        codeGroup = "fc2"
)

// Only the censored rule rejects a result based on the provider's classification.
func (group codeGroup) rejects(info *JavInfo) bool {
	return group == censoredGroup && info.IsUncensored != nil && *info.IsUncensored
}

// ResolveJavByCodes queries the default client using the automatic provider strategy.
func ResolveJavByCodes(ctx context.Context, candidates util.JavCodeCandidates) (*JavInfo, error) {
	return defaultMetadataClient.ResolveJavByCodes(ctx, candidates)
}

// ResolveJavByCodes tries censored, uncensored and FC2 candidates in order,
// then retries censored candidates on backup sites (AvMoo, then JavDB without
// tags). Lookup failures are returned only if no candidate matches.
func (c *MetadataClient) ResolveJavByCodes(ctx context.Context, candidates util.JavCodeCandidates) (*JavInfo, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var failures []error
	lookup := func(code string, group codeGroup, providers []Provider) (*JavInfo, error) {
		for _, provider := range providers {
			info, err := c.lookupJavByCode(ctx, code, provider, group)
			if ctxErr := ctx.Err(); ctxErr != nil {
				return nil, ctxErr
			}
			if err != nil {
				if !errors.Is(err, ErrNotFound) {
					failures = append(failures, fmt.Errorf("resolve jav provider=%s code=%s: %w", provider, code, err))
				}
				continue
			}
			if info == nil || group.rejects(info) {
				continue
			}
			return info, nil
		}
		return nil, nil
	}

	for _, code := range candidates.Censored {
		if info, err := lookup(code, censoredGroup, providersForCode(code, censoredGroup)); err != nil || info != nil {
			return info, err
		}
	}
	for _, code := range candidates.Uncensored {
		if info, err := lookup(code, uncensoredGroup, providersForCode(code, uncensoredGroup)); err != nil || info != nil {
			return info, err
		}
	}
	for _, code := range candidates.FC2 {
		if info, err := lookup(code, fc2Group, providersForCode(code, fc2Group)); err != nil || info != nil {
			return info, err
		}
	}
	// Backup sites run only after every primary lookup missed, so works the
	// primary sites already cover keep their original metadata and request cost.
	for _, code := range candidates.Censored {
		info, err := lookup(code, censoredGroup, c.availableProviders(fallbackProvidersForCode(code)))
		if err != nil || info != nil {
			return withoutFallbackTags(info), err
		}
	}
	if len(failures) > 0 {
		return nil, errors.Join(failures...)
	}
	return nil, ErrNotFound
}

// FC2Providers returns the lookup order shared by metadata and cover downloads.
func FC2Providers() []Provider {
	return []Provider{ProviderAirAV, ProviderFreeJavBT, ProviderAvsox}
}

func providersForCode(code string, group codeGroup) []Provider {
	switch group {
	case fc2Group:
		return FC2Providers()
	case uncensoredGroup:
		return []Provider{ProviderJavBus, ProviderAvsox}
	}

	code = strings.ToUpper(strings.TrimSpace(code))
	switch {
	case strings.HasPrefix(code, "GANA-"):
		return []Provider{ProviderJavMenu, ProviderJavBus}
	case strings.HasPrefix(code, "STARS-"):
		return []Provider{ProviderJavBus, ProviderAvmoo}
	case strings.HasPrefix(code, "AP-"):
		return []Provider{ProviderAvmoo}
	default:
		return []Provider{ProviderJavBus}
	}
}

// fallbackProvidersForCode lists the backup sites for a censored candidate,
// excluding sites its primary route already queried.
func fallbackProvidersForCode(code string) []Provider {
	primary := providersForCode(code, censoredGroup)
	var backups []Provider
	for _, provider := range []Provider{ProviderAvmoo, ProviderJavDB} {
		if !slices.Contains(primary, provider) {
			backups = append(backups, provider)
		}
	}
	return backups
}

// availableProviders drops sites this client has no implementation for, so an
// optional backup site is never reported as a lookup failure.
func (c *MetadataClient) availableProviders(providers []Provider) []Provider {
	available := make([]Provider, 0, len(providers))
	for _, provider := range providers {
		if _, err := c.providerFor(provider); err == nil {
			available = append(available, provider)
		}
	}
	return available
}

// withoutFallbackTags drops JavDB tags, whose vocabulary differs from the
// JavBus/AvMoo genre system and would split the automatic tag filters.
func withoutFallbackTags(info *JavInfo) *JavInfo {
	if info == nil || info.Provider != ProviderJavDB || len(info.Tags) == 0 {
		return info
	}
	copied := *info
	copied.Tags = nil
	return &copied
}
