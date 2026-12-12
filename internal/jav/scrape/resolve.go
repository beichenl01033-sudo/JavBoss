package scrape

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
)

// ResolveJavByCodes queries the default client using the automatic provider strategy.
func ResolveJavByCodes(ctx context.Context, possibleCodes, uncensoredPossibleCodes []string) (*JavInfo, error) {
	return defaultMetadataClient.ResolveJavByCodes(ctx, possibleCodes, uncensoredPossibleCodes)
}

// ResolveJavByCodes tries candidates in order, using each code's preferred providers,
// then tries uncensoredPossibleCodes through Avsox, then retries possibleCodes on
// backup sites (AvMoo, then JavDB without tags). It returns the first hit without
// merging metadata. Empty results and ErrNotFound advance to the next lookup.
// Other lookup errors are collected and returned only if no lookup succeeds;
// ErrNotFound is returned when all lookups miss (including empty candidate lists).
// Cancellation or expiration of ctx stops resolution immediately.
func (c *MetadataClient) ResolveJavByCodes(ctx context.Context, possibleCodes, uncensoredPossibleCodes []string) (*JavInfo, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var failures []error
	lookup := func(code string, provider Provider) (*JavInfo, error) {
		info, err := c.LookupJavByCode(ctx, code, provider)
		if ctxErr := ctx.Err(); ctxErr != nil {
			return nil, ctxErr
		}
		if err != nil {
			if !errors.Is(err, ErrNotFound) {
				failures = append(failures, fmt.Errorf("resolve jav provider=%s code=%s: %w", provider, code, err))
			}
			return nil, nil
		}
		return info, nil
	}

	for _, code := range possibleCodes {
		for _, provider := range providersForCode(code) {
			if info, err := lookup(code, provider); err != nil || info != nil {
				return info, err
			}
		}
	}
	for _, code := range uncensoredPossibleCodes {
		if info, err := lookup(code, ProviderAvsox); err != nil || info != nil {
			return info, err
		}
	}
	// Backup sites run only after every primary lookup missed, so works the
	// primary sites already cover keep their original metadata and request cost.
	for _, code := range possibleCodes {
		tried := providersForCode(code)
		for _, provider := range fallbackProvidersForCode(code) {
			if slices.Contains(tried, provider) {
				continue
			}
			if _, err := c.providerFor(provider); err != nil {
				continue
			}
			info, err := lookup(code, provider)
			if err != nil {
				return nil, err
			}
			if info != nil {
				return withoutFallbackTags(info), nil
			}
		}
	}
	if len(failures) > 0 {
		return nil, errors.Join(failures...)
	}
	return nil, ErrNotFound
}

func providersForCode(code string) []Provider {
	code = strings.ToUpper(strings.TrimSpace(code))
	switch {
	case strings.HasPrefix(code, "FC2-PPV-"):
		return nil // Try FC2 through the uncensored AVSOX fallback.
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

// fallbackProvidersForCode lists backup sites tried after all primary lookups miss.
func fallbackProvidersForCode(code string) []Provider {
	if strings.HasPrefix(strings.ToUpper(strings.TrimSpace(code)), "FC2-PPV-") {
		return nil
	}
	return []Provider{ProviderAvmoo, ProviderJavDB}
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
