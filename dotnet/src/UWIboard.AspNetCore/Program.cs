using Collaboration.WorkTracking.Boards;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using System;
using System.IO;

namespace Collaboration.WorkTracking.UWIboard {

  /// <summary>
  /// Launch target 2: ASP.NET Core service hosting the board UI and the board services (UJMW).
  /// </summary>
  public static class Program {

    /// <summary>
    /// Entry point.
    /// </summary>
    public static void Main(string[] args) {

      WebApplicationBuilder builder = WebApplication.CreateBuilder(args);

      ConfigureServices(builder.Services, builder.Configuration);

      WebApplication app = builder.Build();

      ConfigureApplication(app, builder.Configuration);

      app.Run();

    }

    /// <summary>
    /// Registers the board metadata store and the shared board UI services. The boards themselves are defined by the
    /// connector configuration (on the first start a default board based on the file system connector is created).
    /// </summary>
    private static void ConfigureServices(IServiceCollection services, IConfiguration config) {

      BoardMetadataStore metadataStore = new BoardMetadataStore(new FileSystemBoardMetadataStorage(GetMetadataDirectory(config)));

      services.AddSingleton(metadataStore);

      services.AddControllers().AddNewtonsoftJson();

      services.AddBoardUi(GetMountPath(config));

    }

    /// <summary>
    /// Configures the request pipeline.
    /// </summary>
    private static void ConfigureApplication(WebApplication app, IConfiguration config) {

      app.UseRouting();

      app.MapControllers();
      app.MapBoardUi(GetMountPath(config));

    }

    private static string GetMountPath(IConfiguration config) {

      string mountPath = config["BoardUi:MountPath"];

      if (string.IsNullOrWhiteSpace(mountPath)) {
        return "/";
      }

      return mountPath;
    }

    /// <summary>
    /// Returns the directory of the board metadata files ('BoardMetadata:Directory', relative paths are resolved
    /// against the application directory). Default: 'BoardMetadata' within the application directory.
    /// </summary>
    private static string GetMetadataDirectory(IConfiguration config) {

      string directory = config["BoardMetadata:Directory"];

      if (string.IsNullOrWhiteSpace(directory)) {
        directory = "BoardMetadata";
      }

      return Path.GetFullPath(directory, AppContext.BaseDirectory);
    }

  }

}
