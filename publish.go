package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

type Publisher struct {
	pool    *Torrents
	network *Network
}

type Upload struct {
	Token       string   `json:"torrentToken"`
	Title       string   `json:"title"`
	Description string   `json:"description"`
	Group       string   `json:"groupId"`
	Team        string   `json:"teamId"`
	Address     string   `json:"address"`
	IDType      string   `json:"animeIdType"`
	ID          string   `json:"animeId"`
	MikanID     *int     `json:"mikanBangumiId"`
	Episode     string   `json:"episodeKey"`
	Resolution  string   `json:"resolution"`
	Languages   []string `json:"language"`
	Subtitle    string   `json:"subtitle"`
	Format      string   `json:"format"`
	Version     string   `json:"version"`
	Preview     bool     `json:"preview"`
	Nyaa        bool     `json:"nyaa"`
	Category    string   `json:"nyaaCategory"`
	Information string   `json:"nyaaInformation"`
	Hidden      bool     `json:"nyaaHidden"`
	Remake      bool     `json:"nyaaRemake"`
}

var posterPattern = regexp.MustCompile(`(?i)<img[^>]+src="([^"]+)"`)

func uploadRequest(site string, account Account, data Upload, file Torrent) (request, error) {
	call := request{headers: map[string]string{"User-Agent": account.agent()}}
	if data.Category == "" {
		data.Category = "1_3"
	}
	var fields url.Values
	var field string
	switch site {
	case "anibt":
		call.address = anibt + "/api/releases/publish"
		call.headers["Authorization"] = "Bearer " + account.Key
		field = "torrent"
		fields = url.Values{"animeIdType": {data.IDType}, "animeId": {data.ID}}
		if data.Version == "" {
			data.Version = "v1"
		}
		for key, value := range map[string]string{"title": data.Title, "episodeKey": data.Episode, "resolution": data.Resolution, "subtitle": data.Subtitle, "format": data.Format, "version": data.Version, "notes": data.Description} {
			if strings.TrimSpace(value) != "" {
				fields.Set(key, value)
			}
		}
		for _, language := range data.Languages {
			if strings.TrimSpace(language) != "" {
				fields.Add("language", language)
			}
		}
		if data.Preview {
			fields.Set("preview", "true")
		}
		if data.Nyaa {
			fields.Set("nyaa", "true")
			fields.Set("nyaaCategory", data.Category)
		}
	case "mikan":
		call.address = "https://api.mikanani.me/api/episode"
		call.headers["Authorization"] = "MikanHash " + account.Token
		body := Document{"name": data.Title, "description": data.Description, "torrentBase64": base64.StdEncoding.EncodeToString(file.Bytes)}
		if data.MikanID != nil && account.SubtitleGroup != nil && *data.MikanID > 0 && *account.SubtitleGroup > 0 {
			body["bangumiId"] = *data.MikanID
			body["subtitleGroupId"] = *account.SubtitleGroup
		}
		if account.PublishGroup != nil && *account.PublishGroup > 0 {
			body["publishGroupId"] = *account.PublishGroup
		}
		err := call.postJSON(body)
		return call, err
	case "nyaa":
		call.address = sites[site] + "/api/upload"
		call.headers["Authorization"] = account.basic()
		metadata, err := json.Marshal(Document{"name": data.Title, "category": data.Category, "information": data.Information, "description": data.Description, "anonymous": account.Anonymous, "hidden": data.Hidden, "complete": false, "remake": data.Remake, "trusted": true})
		if err != nil {
			return call, err
		}
		field = "torrent"
		fields = url.Values{"torrent_data": {string(metadata)}}
	case "dmhy":
		if data.Address != "https://www.dmhy.org/topics/add" && data.Address != "https://share.dmhy.org/topics/add" {
			return call, errors.New("无效的动漫花园发布页")
		}
		call.address = data.Address
		call.headers["Referer"] = call.address
		poster := ""
		if match := posterPattern.FindStringSubmatch(data.Description); match != nil {
			poster = match[1]
		}
		field = "bt_file"
		fields = url.Values{"sort_id": {"2"}, "team_id": {data.Team}, "bt_data_title": {data.Title}, "poster_url": {poster}, "bt_data_intro": {data.Description}, "tracker": {""}, "MAX_FILE_SIZE": {"2097152"}, "disable_download_seed_file": {"0"}, "emule_resource": {""}, "synckey": {""}, "submit": {"提交"}}
	case "acgnxAsia", "acgnxGlobal":
		call.address = sites[site] + "/user.php?o=api&op=upload"
		sortID := "1"
		if site == "acgnxGlobal" {
			sortID = "4"
		}
		field = "bt_file"
		fields = url.Values{"mod": {"upload"}, "sort_id": {sortID}, "title": {data.Title}, "intro": {data.Description}, "discuss_url": {""}, "Anonymous_Post": {"0"}, "Team_Post": {"1"}, "uid": {account.UID}, "api_token": {account.Token}}
	case "bangumiMoe":
		call.address = sites[site] + "/api/torrent/add"
		field = "file"
		fields = url.Values{"category_tag_id": {"549ef207fe682f7549f1ea90"}, "title": {data.Title}, "introduction": {data.Description}, "tag_ids": {""}, "btskey": {"undefined"}, "team_id": {data.Team}}
	case "acgrip":
		base, err := acgripBaseURL(account.APIURL)
		if err != nil {
			return call, err
		}
		call.address = base + "/posts"
		call.headers["Authorization"] = "Bearer " + normalizeAcgripToken(account.Token)
		body := Document{
			"title":          data.Title,
			"category_id":    1,
			"content":        data.Description,
			"content_format": "markdown",
			"torrent":        base64.StdEncoding.EncodeToString(file.Bytes),
		}
		if account.Team {
			if teamID, parseErr := strconv.Atoi(strings.TrimSpace(data.Team)); parseErr == nil && teamID > 0 {
				body["team_id"] = teamID
			} else if account.PublishGroup != nil && *account.PublishGroup > 0 {
				body["team_id"] = *account.PublishGroup
			}
		}
		err = call.postJSON(body)
		return call, err
	default:
		return call, errors.New("未知发布站点")
	}
	err := call.form(fields, field, file)
	return call, err
}

func (publisher *Publisher) Publish(ctx context.Context, site string, account Account, data Upload) (Reply, error) {
	file, ok := publisher.pool.live.Load(data.Token)
	if !ok {
		return Reply{}, errors.New("种子已不在内存中，请重新添加文件")
	}
	call, err := uploadRequest(site, account, data, file.(Torrent))
	if err != nil {
		return Reply{}, err
	}
	if site == "dmhy" || site == "bangumiMoe" {
		call.jar, err = accountJar(data.Group, site)
		if err != nil {
			return Reply{}, err
		}
	}
	return publisher.network.send(ctx, call)
}
